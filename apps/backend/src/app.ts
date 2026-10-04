import type { Logger } from '@aws-lambda-powertools/logger'
import { randomUUID } from 'node:crypto'
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb'
import { Hono } from 'hono'
import type { DbClients } from './config.ts'

export interface AppDeps {
  db: DbClients
  tableName: string
  logger: Logger
  version: string
}

export interface AppEnv {
  Variables: { correlationId: string }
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

    // Hono routes handler errors to onError, so this runs exactly once, also for 500s.
    // Deliberately logs no headers or bodies.
    logger.info('request completed', {
      correlationId,
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Math.round((performance.now() - start) * 1000) / 1000,
    })
  })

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
