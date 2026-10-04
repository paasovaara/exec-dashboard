import type { Logger } from '@aws-lambda-powertools/logger'
import { PushRequestSchema, zodIssuesToWire, type PushResult, type WireIssue } from '@exec-dashboard/shared'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AppEnv } from '../app.ts'
import { InvalidCursorError } from './cursor.ts'
import { StoreBusyError, type SyncStore } from './store.ts'

/** 1 MiB; larger push bodies get 413 before anything is parsed or applied. */
export const MAX_PUSH_BYTES = 1_048_576
const DEFAULT_PULL_LIMIT = 500
const MAX_PULL_LIMIT = 500

/*
 * Every issue list below is fixed text or derived from codes only (zodIssuesToWire), so client
 * input (values, cursors, body fragments) is never echoed back or logged.
 */
const invalidRequest = (issues: WireIssue[]) => ({ error: 'invalid_request' as const, issues })

function countByStatus(results: PushResult[]) {
  const counts = { applied: 0, duplicate: 0, rejected: 0 }
  for (const r of results) counts[r.status]++
  return counts
}

/**
 * Sync and export routes. The user id always comes from the auth middleware (`c.get('userId')`),
 * never from the request. Auth is mounted on `/sync/*` and `/export` by createApp.
 */
export function syncRoutes(store: SyncStore, logger: Logger): Hono<AppEnv> {
  const app = new Hono<AppEnv>()

  const userOf = (c: { get: (k: 'userId') => string | undefined }): string => {
    const id = c.get('userId')
    // Unreachable behind the auth middleware; fail closed rather than touch another partition.
    if (id === undefined) throw new Error('missing authenticated user')
    return id
  }

  app.post(
    '/sync/push',
    bodyLimit({
      maxSize: MAX_PUSH_BYTES,
      onError: (c) => c.json({ error: 'payload_too_large' }, 413),
    }),
    async (c) => {
      const userId = userOf(c)
      const correlationId = c.get('correlationId')
      let body: unknown
      try {
        body = await c.req.json()
      } catch {
        // Oversized bodies are answered by bodyLimit's onError (413) before this runs.
        return c.json(invalidRequest([{ path: '', message: 'Body must be valid JSON' }]), 400)
      }
      const parsed = PushRequestSchema.safeParse(body)
      if (!parsed.success) return c.json(invalidRequest(zodIssuesToWire(parsed.error)), 400)

      try {
        const out = await store.pushChanges(userId, parsed.data.changes)
        logger.info('push processed', { correlationId, userId, ...countByStatus(out.results) })
        return c.json(out)
      } catch (err) {
        if (err instanceof StoreBusyError) {
          logger.warn('push busy', {
            correlationId,
            userId,
            ...countByStatus(err.results),
            failedIndex: err.failedIndex,
          })
          return c.json({ error: 'busy' }, 503)
        }
        throw err
      }
    },
  )

  app.get('/sync/pull', async (c) => {
    const userId = userOf(c)
    const issues: WireIssue[] = []
    const rawLimit = c.req.query('limit')
    let limit = DEFAULT_PULL_LIMIT
    if (rawLimit !== undefined) {
      const n = /^\d{1,6}$/.test(rawLimit) ? Number(rawLimit) : NaN
      if (Number.isInteger(n) && n >= 1 && n <= MAX_PULL_LIMIT) limit = n
      else issues.push({ path: 'limit', message: 'Must be an integer between 1 and 500' })
    }
    if (issues.length > 0) return c.json(invalidRequest(issues), 400)

    try {
      return c.json(await store.pullSince(userId, c.req.query('since'), limit))
    } catch (err) {
      if (err instanceof InvalidCursorError) {
        return c.json(invalidRequest([{ path: 'since', message: 'Invalid cursor' }]), 400)
      }
      if (err instanceof StoreBusyError) {
        logger.warn('pull busy', { correlationId: c.get('correlationId'), userId })
        return c.json({ error: 'busy' }, 503)
      }
      throw err
    }
  })

  app.get('/export', async (c) => {
    const userId = userOf(c)
    // Not validated against the strict shared ExportSchema: stored history is checked
    // structurally by the store so older, looser changes always export.
    const data = await store.exportAll(userId)
    const date = new Date().toISOString().slice(0, 10)
    c.header('content-disposition', `attachment; filename="exec-dashboard-export-${date}.json"`)
    return c.json(data)
  })

  return app
}
