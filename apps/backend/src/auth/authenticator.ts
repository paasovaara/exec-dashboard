import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../app.ts'

export interface AuthIdentity {
  userId: string
}

/** Resolves the caller from the raw Authorization header; null means not authenticated. */
export interface Authenticator {
  authenticate(authorizationHeader: string | undefined): AuthIdentity | null | Promise<AuthIdentity | null>
}

/**
 * Rejects requests without a valid identity with 401 before any handler runs.
 * Fails closed: with no authenticator configured every request is rejected.
 * Never logs or echoes the Authorization header.
 */
export function authMiddleware(authenticator: Authenticator | undefined) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const identity = authenticator
      ? await authenticator.authenticate(c.req.header('authorization'))
      : null
    if (!identity) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    c.set('userId', identity.userId)
    await next()
  })
}
