import { describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createDbClients } from './config.ts'
import { createLogger } from './logger.ts'

const SECRET_TOKEN = 'Bearer super-secret-token-value'

function setup() {
  const lines: string[] = []
  const logger = createLogger({ version: '9.9.9', sink: (l) => lines.push(l) })
  const db = createDbClients({
    dynamodbEndpoint: 'http://localhost:1',
    region: 'eu-north-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  })
  const app = createApp({ db, tableName: 'unused', logger, version: '9.9.9' })
  // Test-only routes; Hono accepts routes added before the first request.
  app.get('/__ok', (c) => c.json({ ok: true }))
  app.post('/__echo', (c) => c.json({ reply: 'response-body-marker' }))
  app.get('/__boom', () => {
    throw new Error('secret /Users/x/file.ts detail')
  })
  const logs = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>)
  return { app, logs, lines }
}

describe('correlation id', () => {
  it('uses a valid supplied id', async () => {
    const { app } = setup()
    const res = await app.request('/__ok', { headers: { 'x-correlation-id': 'abc-123' } })
    expect(res.headers.get('x-correlation-id')).toBe('abc-123')
  })

  it('generates a distinct id per request when none supplied', async () => {
    const { app } = setup()
    const a = (await app.request('/__ok')).headers.get('x-correlation-id')
    const b = (await app.request('/__ok')).headers.get('x-correlation-id')
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    expect(a).not.toBe(b)
  })

  it.each([
    ['too long', 'a'.repeat(129)],
    ['bad characters', 'abc 123;<x>'],
  ])('ignores an invalid id (%s)', async (_name, bad) => {
    const { app } = setup()
    const res = await app.request('/__ok', { headers: { 'x-correlation-id': bad } })
    const id = res.headers.get('x-correlation-id')
    expect(id).toBeTruthy()
    expect(id).not.toBe(bad)
  })

  it('accepts a 128-character id', async () => {
    const { app } = setup()
    const id = 'a'.repeat(128)
    const res = await app.request('/__ok', { headers: { 'x-correlation-id': id } })
    expect(res.headers.get('x-correlation-id')).toBe(id)
  })
})

describe('request logging', () => {
  it('logs exactly one JSON line per request with required fields', async () => {
    const { app, logs } = setup()
    const res = await app.request('/__ok?x=1', { headers: { 'x-correlation-id': 'req-1' } })
    expect(res.headers.get('x-correlation-id')).toBe('req-1')
    const all = logs()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({
      level: 'INFO',
      service: 'exec-dashboard-backend',
      version: '9.9.9',
      correlationId: 'req-1',
      method: 'GET',
      route: '/__ok',
      status: 200,
    })
    expect(typeof all[0]?.timestamp).toBe('string')
    expect(typeof all[0]?.durationMs).toBe('number')
    expect(all[0]).not.toHaveProperty('userId')
  })

  it('does not log sensitive headers or bodies', async () => {
    const { app, lines } = setup()
    await app.request('/__echo', {
      method: 'POST',
      headers: { authorization: SECRET_TOKEN, cookie: 'sid=cookie-marker' },
      body: 'request-body-marker',
    })
    expect(lines.length).toBeGreaterThan(0)
    const joined = lines.join('\n')
    expect(joined).not.toContain('super-secret-token-value')
    expect(joined).not.toContain('cookie-marker')
    expect(joined).not.toContain('request-body-marker')
    expect(joined).not.toContain('response-body-marker')
  })

  it('logs unmatched route for 404 responses', async () => {
    const { app, logs, lines } = setup()
    const res = await app.request('/does-not-exist/abc123?q=secretq')
    expect(res.status).toBe(404)
    const all = logs()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ route: 'unmatched', status: 404 })
    const joined = lines.join('\n')
    expect(joined).not.toContain('abc123')
    expect(joined).not.toContain('secretq')
  })

  it('logs route pattern for parameterized routes', async () => {
    const { app, logs, lines } = setup()
    app.get('/__items/:id', (c) => c.json({ item: c.req.param('id') }))
    const res = await app.request('/__items/xyz789?q=secretq')
    expect(res.status).toBe(200)
    const all = logs()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ route: '/__items/:id' })
    const joined = lines.join('\n')
    expect(joined).not.toContain('xyz789')
    expect(joined).not.toContain('secretq')
  })

  it('logs userId when set in context', async () => {
    const { app, logs } = setup()
    app.get('/__authenticated', (c) => {
      c.set('userId', 'u1')
      return c.json({ ok: true })
    })
    const res = await app.request('/__authenticated')
    expect(res.status).toBe(200)
    const all = logs()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ route: '/__authenticated', userId: 'u1' })
  })
})

describe('safe error responses', () => {
  it('returns 404 not_found with a correlation id and logs the request', async () => {
    const { app, logs } = setup()
    const res = await app.request('/does-not-exist')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    const id = res.headers.get('x-correlation-id')
    expect(id).toBeTruthy()
    expect(logs()).toHaveLength(1)
    expect(logs()[0]).toMatchObject({ status: 404, correlationId: id })
  })

  it('returns a generic 500, no leaks, and logs the error with the same id', async () => {
    const { app, logs } = setup()
    const res = await app.request('/__boom', { headers: { 'x-correlation-id': 'boom-1' } })
    expect(res.status).toBe(500)
    expect(res.headers.get('x-correlation-id')).toBe('boom-1')
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ error: 'internal_error', correlationId: 'boom-1' })
    expect(text).not.toContain('secret')
    expect(text).not.toContain('/Users')
    expect(text).not.toMatch(/\bat\s/)

    const all = logs()
    const errors = all.filter((l) => l.level === 'ERROR')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ correlationId: 'boom-1' })
    expect(JSON.stringify(errors[0])).toContain('secret /Users/x/file.ts detail')
    const requests = all.filter((l) => l.route === '/__boom')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ status: 500, correlationId: 'boom-1' })
  })
})
