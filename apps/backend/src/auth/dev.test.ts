import { describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { createDbClients, loadConfig } from '../config.ts'
import { createLogger } from '../logger.ts'
import { assertDevAuthAllowed, devAuthenticator } from './dev.ts'

function setup(withAuth: boolean) {
  const lines: string[] = []
  const logger = createLogger({ version: '9.9.9', sink: (l) => lines.push(l) })
  const db = createDbClients({
    dynamodbEndpoint: 'http://localhost:1',
    region: 'eu-north-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  })
  const app = createApp({
    db,
    tableName: 'unused',
    logger,
    version: '9.9.9',
    authenticator: withAuth ? devAuthenticator : undefined,
  })
  return { app, lines }
}

const PATHS = ['/sync/pull', '/export']

describe('auth middleware (api-auth)', () => {
  it.each(PATHS)('Missing credentials: %s -> 401 unauthorized', async (path) => {
    const { app } = setup(true)
    const res = await app.request(path)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it.each(PATHS)('No authenticator configured: %s -> 401 for any header', async (path) => {
    const { app } = setup(false)
    for (const h of ['Bearer dev:alice', 'Bearer anything', 'Basic xyz']) {
      const res = await app.request(path, { headers: { authorization: h } })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'unauthorized' })
    }
  })

  it('Health needs no sign-in', async () => {
    const { app } = setup(false)
    const res = await app.request('/health')
    expect(res.status).not.toBe(401)
  })

  it('Valid dev token reaches past auth and the log line carries userId', async () => {
    const { app, lines } = setup(true)
    const res = await app.request('/sync/pull', { headers: { authorization: 'Bearer dev:alice' } })
    expect(res.status).toBe(404) // no data routes yet (task 3.2)
    const log = JSON.parse(lines[0]) as { userId?: string }
    expect(log.userId).toBe('alice')
  })

  it('Sensitive: no log line contains the authorization header value', async () => {
    const { app, lines } = setup(true)
    await app.request('/sync/pull', { headers: { authorization: 'Bearer dev:alice' } })
    await app.request('/export', { headers: { authorization: 'Bearer dev:bad user' } })
    expect(lines.length).toBeGreaterThan(0)
    const joined = lines.join('\n')
    expect(joined).not.toContain('Bearer dev:alice')
    expect(joined).not.toContain('Bearer dev:bad user')
  })

  it.each([
    ['empty id', 'Bearer dev:'],
    ['space in id', 'Bearer dev:a b'],
    ['65 chars', 'Bearer dev:' + 'a'.repeat(65)],
    ['wrong scheme', 'Basic xyz'],
    ['no Bearer', 'dev:alice'],
  ])('Malformed dev token (%s) -> 401', async (_n, header) => {
    const { app } = setup(true)
    const res = await app.request('/sync/pull', { headers: { authorization: header } })
    expect(res.status).toBe(401)
  })

  it('accepts a 64-char id and returns identity', () => {
    expect(devAuthenticator.authenticate('Bearer dev:' + 'a_-9'.repeat(16))).toEqual({
      userId: 'a_-9'.repeat(16),
    })
    expect(devAuthenticator.authenticate(undefined)).toBeNull()
  })
})

describe('assertDevAuthAllowed (dev-auth guard)', () => {
  const local = { authMode: 'dev' as const, dynamodbEndpoint: 'http://localhost:8000' }

  it.each(['http://localhost:8000', 'http://127.0.0.1:8000', 'http://[::1]:8000'])(
    'allows loopback endpoint %s',
    (dynamodbEndpoint) => {
      expect(() => assertDevAuthAllowed({ authMode: 'dev', dynamodbEndpoint }, {})).not.toThrow()
    },
  )

  it('rejects production', () => {
    expect(() => assertDevAuthAllowed(local, { NODE_ENV: 'production' })).toThrow(
      'dev sign-in is not allowed in production',
    )
  })

  it('rejects real AWS data store (no endpoint)', () => {
    expect(() => assertDevAuthAllowed({ authMode: 'dev', dynamodbEndpoint: undefined }, {})).toThrow(
      'dev sign-in requires a local data store',
    )
  })

  it('rejects a non-loopback endpoint', () => {
    expect(() =>
      assertDevAuthAllowed(
        { authMode: 'dev', dynamodbEndpoint: 'https://dynamodb.eu-north-1.amazonaws.com' },
        {},
      ),
    ).toThrow('dev sign-in requires a local data store')
  })

  it('rejects look-alike hosts', () => {
    expect(() =>
      assertDevAuthAllowed({ authMode: 'dev', dynamodbEndpoint: 'http://localhost.evil.com:8000' }, {}),
    ).toThrow('dev sign-in requires a local data store')
  })
})

describe('AUTH_MODE config', () => {
  it('parses dev; empty/unset is undefined', () => {
    expect(loadConfig({ AUTH_MODE: 'dev' }).authMode).toBe('dev')
    expect(loadConfig({ AUTH_MODE: '' }).authMode).toBeUndefined()
    expect(loadConfig({}).authMode).toBeUndefined()
  })

  it('Unknown auth mode fails with a message naming it', () => {
    expect(() => loadConfig({ AUTH_MODE: 'cognito' })).toThrow(/cognito/)
  })
})
