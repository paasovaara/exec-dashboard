import type { Logger } from '@aws-lambda-powertools/logger'
import { randomUUID } from 'node:crypto'
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb'
import { Hono, type Context } from 'hono'
import { routePath } from 'hono/route'
import { authMiddleware, type Authenticator } from './auth/authenticator.ts'
import type { DbClients } from './config.ts'
import { syncRoutes } from './sync/routes.ts'
import { createSyncStore, type SyncStore } from './sync/store.ts'

export interface AppDeps {
  db: DbClients
  tableName: string
  logger: Logger
  version: string
  /** Absent means every protected route returns 401 (fail closed). */
  authenticator?: Authenticator
  /** Defaults to a DynamoDB-backed store built from `db` and `tableName`; injectable for tests. */
  store?: SyncStore
}

export interface AppEnv {
  Variables: { correlationId: string; userId?: string }
}

export const CORRELATION_HEADER = 'x-correlation-id'
const VALID_CORRELATION_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Upper bound for the health probe; the spec requires a 503 within 3 s. */
const HEALTH_TIMEOUT_MS = 2000

/**
 * Builds the Hono app: cross-cutting behaviour (correlation id, request log, safe errors)
 * plus /health. Later tasks add their routes on the returned app using `deps`.
 */
export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { logger } = deps
  const app = new Hono<AppEnv>()

  app.use('*', async (c, next) => {
    const supplied = c.req.header(CORRELATION_HEADER)
    const correlationId =
      supplied !== undefined && VALID_CORRELATION_ID.test(supplied) ? supplied : randomUUID()
    c.set('correlationId', correlationId)
    // Set before the handler so it is also on responses built by notFound/onError.
    c.header(CORRELATION_HEADER, correlationId)

    const start = performance.now()
    await next()

    // If only the global '*' or '/*' matched, report 'unmatched'.
    const matched = routePath(c as Context<AppEnv>)
    const route = matched === '' || matched === '*' || matched === '/*' ? 'unmatched' : matched

    // Hono routes handler errors to onError, so this runs exactly once, also for 500s.
    // Deliberately logs no headers or bodies.
    const logData: Record<string, unknown> = {
      correlationId,
      method: c.req.method,
      route,
      status: c.res.status,
      durationMs: Math.round((performance.now() - start) * 1000) / 1000,
    }
    const userId = c.get('userId')
    if (userId !== undefined) {
      logData.userId = userId
    }
    logger.info('request completed', logData)
  })

  // Everything except /health requires sign-in; data routes are added under /sync/* and /export.
  // Note: an unknown path under /sync/* is rejected/404ed with the matched pattern '/sync/*' as its
  // log `route`, never the concrete path.
  const auth = authMiddleware(deps.authenticator)
  app.use('/sync/*', auth)
  app.use('/export', auth)

  app.route('/', syncRoutes(deps.store ?? createSyncStore({ doc: deps.db.doc, tableName: deps.tableName }), logger))

  // Unauthenticated and returns no user data: only status and version, never error detail.
  app.get('/health', async (c) => {
    try {
      // The abort signal bounds the whole send, including SDK retries/backoff.
      await deps.db.client.send(new DescribeTableCommand({ TableName: deps.tableName }), {
        abortSignal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      })
      return c.json({ status: 'ok', version: deps.version })
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err))
      logger.warn('health check failed', {
        correlationId: c.get('correlationId'),
        error: { name: e.name, message: e.message },
      })
      return c.json({ status: 'unavailable', version: deps.version }, 503)
    }
  })

  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  app.onError((err, c) => {
    const correlationId = c.get('correlationId')
    logger.error('unhandled error', {
      correlationId,
      error: { name: err.name, message: err.message, stack: err.stack },
    })
    return c.json({ error: 'internal_error', correlationId }, 500)
  })

  return app
}
