import type { Logger } from '@aws-lambda-powertools/logger'
import { randomUUID } from 'node:crypto'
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

/**
 * Builds the Hono app. Routes (e.g. /health) are added on the returned app by later
 * tasks using `deps`; this function owns only the cross-cutting behaviour.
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
