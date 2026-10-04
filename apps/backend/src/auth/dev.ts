import type { Config } from '../config.ts'
import type { Authenticator } from './authenticator.ts'

const DEV_TOKEN = /^Bearer dev:([A-Za-z0-9_-]{1,64})$/
// URL.hostname keeps the brackets for IPv6 literals.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * Local-development sign-in stub: accepts exactly `Bearer dev:<userId>`.
 * Must never be reachable outside local runs; only src/server.ts may import this module
 * (enforced by ESLint no-restricted-imports) and it is guarded by assertDevAuthAllowed.
 */
export const devAuthenticator: Authenticator = {
  authenticate(header) {
    const match = header === undefined ? null : DEV_TOKEN.exec(header)
    return match?.[1] ? { userId: match[1] } : null
  },
}

/** Throws unless dev sign-in is safe: not production, and a loopback local data store. */
export function assertDevAuthAllowed(
  config: Pick<Config, 'authMode' | 'dynamodbEndpoint'>,
  env: NodeJS.ProcessEnv,
): void {
  if (config.authMode !== 'dev') return
  if (env.NODE_ENV === 'production') {
    throw new Error('dev sign-in is not allowed in production')
  }
  const reason = 'dev sign-in requires a local data store (loopback DYNAMODB_ENDPOINT)'
  if (!config.dynamodbEndpoint) throw new Error(reason)
  let hostname: string
  try {
    hostname = new URL(config.dynamodbEndpoint).hostname
  } catch {
    throw new Error(reason)
  }
  if (!LOOPBACK_HOSTS.has(hostname)) throw new Error(reason)
}
