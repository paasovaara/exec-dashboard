import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import type { Authenticator } from '../auth/authenticator.ts'
import { createLogger } from '../logger.ts'
import { useTestTable } from '../test/table.ts'
import { StoreBusyError, type SyncStore } from './store.ts'

const t = useTestTable()

// The import guard (eslint no-restricted-imports/-syntax) allows auth/dev.ts only in server.ts and
// dev.test.ts, so this test brings its own header-to-user authenticator with the same
// `Bearer dev:<id>` shape (an empty id is invalid) instead of importing the dev module.
const devAuthenticator: Authenticator = {
  authenticate: (h) => {
    const m = /^Bearer dev:([A-Za-z0-9_-]{1,64})$/.exec(h ?? '')
    return m ? { userId: m[1] } : null
  },
}

function setup(store?: SyncStore) {
  const lines: string[] = []
  const logger = createLogger({ version: '9.9.9', sink: (l) => lines.push(l) })
  const app = createApp({
    db: t,
    tableName: t.tableName,
    logger,
    version: '9.9.9',
    authenticator: devAuthenticator,
    store,
  })
  const as = (user: string) => ({ authorization: `Bearer dev:${user}` })
  const push = (user: string, body: unknown, raw = false) =>
    app.request('/sync/push', {
      method: 'POST',
      headers: { ...as(user), 'content-type': 'application/json' },
      body: raw ? (body as string) : JSON.stringify(body),
    })
  const get = (user: string, path: string) => app.request(path, { headers: as(user) })
  const logs = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>)
  return { app, lines, logs, as, push, get }
}

const user = () => `u-${randomUUID()}`
let wall = 1000
const task = (over: Record<string, unknown> = {}) => ({
  changeId: randomUUID(),
  deviceId: 'dev-a',
  hlc: { wallMs: ++wall, counter: 0 },
  entityType: 'task',
  entityId: randomUUID(),
  op: 'upsert',
  fields: { title: 'T', urgency: true, importance: false },
  ...over,
})

describe('POST /sync/push', () => {
  it('Valid task upsert is accepted', async () => {
    const { push } = setup()
    const res = await push(user(), { changes: [task()] })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ status: string }>; cursor: string }
    expect(body.results[0].status).toBe('applied')
    expect(typeof body.cursor).toBe('string')
  })

  it('Too many changes -> 400, nothing stored', async () => {
    const { push, get } = setup()
    const u = user()
    const res = await push(u, { changes: Array.from({ length: 101 }, () => task()) })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; issues: unknown[] }
    expect(body.error).toBe('invalid_request')
    expect(body.issues.length).toBeGreaterThan(0)
    const pulled = (await (await get(u, '/sync/pull')).json()) as { entities: unknown[] }
    expect(pulled.entities).toEqual([])
    const exp = (await (await get(u, '/export')).json()) as { changes: unknown[] }
    expect(exp.changes).toEqual([])
  })

  it('empty changes array -> 400', async () => {
    const res = await setup().push(user(), { changes: [] })
    expect(res.status).toBe(400)
  })

  it('Body too large -> 413, nothing stored', async () => {
    const { push, get } = setup()
    const u = user()
    const res = await push(u, { changes: [task({ fields: { title: 'x'.repeat(1_100_000) } })] })
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: 'payload_too_large' })
    const exp = (await (await get(u, '/export')).json()) as { changes: unknown[] }
    expect(exp.changes).toEqual([])
  })

  it('Body too large without content-length (streamed) -> 413', async () => {
    const { app, as } = setup()
    const big = new TextEncoder().encode(JSON.stringify({ changes: [task({ fields: { title: 'x'.repeat(1_100_000) } })] }))
    const stream = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(big)
        ctrl.close()
      },
    })
    const res = await app.request('/sync/push', {
      method: 'POST',
      headers: { ...as(user()), 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: 'payload_too_large' })
  })

  it('Validation error does not echo values', async () => {
    const { push, lines } = setup()
    const bad = task({ fields: { title: 'secret-marker', urgency: 'secret-marker', importance: false } })
    const res = await push(user(), { changes: [bad], secretKey: 'secret-marker' })
    const text = await res.text()
    expect(text).not.toContain('secret-marker')
    expect(lines.join('\n')).not.toContain('secret-marker')
    // A non-object envelope with the marker is also not echoed.
    const res2 = await push(user(), 'secret-marker')
    expect(res2.status).toBe(400)
    expect(await res2.text()).not.toContain('secret-marker')
    expect(lines.join('\n')).not.toContain('secret-marker')
  })

  it('Non-JSON body -> 400 with a fixed issue', async () => {
    const { push, lines } = setup()
    const res = await push(user(), 'not json secret-marker{', true)
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string; issues: unknown[] }
    expect(body.error).toBe('invalid_request')
    expect(JSON.stringify(body)).not.toContain('secret-marker')
    expect(lines.join('\n')).not.toContain('secret-marker')
  })

  it('deeply nested metadata is rejected per change and does not fail the batch', async () => {
    const { push } = setup()
    // Built as raw text: JSON.stringify itself cannot serialize this depth.
    const deepText = '['.repeat(20_000) + ']'.repeat(20_000)
    const one = (c: unknown) => JSON.stringify(c)
    const bad = one(task({ fields: { title: 'T' } })).replace('"title":"T"', `"title":"T","metadata":{"a":${deepText}}`)
    const res = await push(user(), `{"changes":[${one(task())},${bad},${one(task())}]}`, true)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { results: Array<{ status: string; error?: string }> }
    expect(body.results.map((r) => r.status)).toEqual(['applied', 'rejected', 'applied'])
    expect(body.results[1].error).toBe('validation_failed')
  })

  it('metadata nested to the maximum depth within 10,000 chars is applied and round-trips', async () => {
    const { push, get } = setup()
    const u = user()
    const depth = 4_990 // {"a":[[...]]} is 2*depth + 6 = 9,986 chars
    const nested = '['.repeat(depth) + ']'.repeat(depth)
    const id = randomUUID()
    const text = JSON.stringify({ changes: [task({ entityId: id, fields: { title: 'T', urgency: true, importance: false, metadata: 'M' } })] }).replace(
      '"metadata":"M"',
      `"metadata":{"a":${nested}}`,
    )
    const res = await push(u, text, true)
    expect(res.status).toBe(200)
    expect(((await res.json()) as { results: Array<{ status: string }> }).results[0].status).toBe('applied')
    const check = (e: { entityId: string; data: { metadata?: unknown } }) => {
      expect(e.entityId).toBe(id)
      expect(JSON.stringify(e.data.metadata)).toBe(`{"a":${nested}}`)
    }
    const pulled = (await (await get(u, '/sync/pull')).json()) as { entities: Parameters<typeof check>[0][] }
    check(pulled.entities[0])
    const exp = (await (await get(u, '/export')).json()) as { entities: Parameters<typeof check>[0][]; changes: unknown[] }
    check(exp.entities[0])
    expect(exp.changes).toHaveLength(1)
  })

  it('extra top-level keys are tolerated', async () => {
    const res = await setup().push(user(), { changes: [task()], extra: 1 })
    expect(res.status).toBe(200)
  })

  it('logs counts only, with correlationId and userId', async () => {
    const { push, logs, lines } = setup()
    const u = user()
    const c = task()
    await push(u, { changes: [c, c, task({ fields: { title: 5 } })] })
    const line = logs().find((l) => l.msg === 'push processed' || l.message === 'push processed')
    expect(line).toMatchObject({ userId: u, applied: 1, duplicate: 1, rejected: 1 })
    expect(line?.correlationId).toBeTruthy()
    expect(lines.join('\n')).not.toContain(c.entityId)
  })

  it('Busy store -> 503 busy', async () => {
    const busy = {
      pushChanges: () => Promise.reject(new StoreBusyError([], 0)),
      pullSince: () => Promise.reject(new StoreBusyError()),
      exportAll: () => Promise.reject(new StoreBusyError()),
    } as unknown as SyncStore
    const { push, get } = setup(busy)
    const res = await push(user(), { changes: [task()] })
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: 'busy' })
    const pull = await get(user(), '/sync/pull')
    expect(pull.status).toBe(503)
    expect(await pull.json()).toEqual({ error: 'busy' })
  })
})

describe('GET /sync/pull', () => {
  it('push then pull round-trips; the push cursor is usable as since', async () => {
    const { push, get } = setup()
    const u = user()
    const c = task()
    const pushed = (await (await push(u, { changes: [c] })).json()) as { cursor: string }
    const res = await get(u, '/sync/pull')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { entities: Array<{ entityId: string }>; cursor: string; hasMore: boolean }
    expect(body.entities.map((e) => e.entityId)).toEqual([c.entityId])
    expect(body.hasMore).toBe(false)
    const again = (await (
      await get(u, `/sync/pull?since=${encodeURIComponent(pushed.cursor)}`)
    ).json()) as { entities: unknown[]; hasMore: boolean }
    expect(again.entities).toEqual([])
    expect(again.hasMore).toBe(false)
  })

  it('limit pages through entities', async () => {
    const { push, get } = setup()
    const u = user()
    await push(u, { changes: [task(), task()] })
    const body = (await (await get(u, '/sync/pull?limit=1')).json()) as { entities: unknown[]; hasMore: boolean }
    expect(body.entities).toHaveLength(1)
    expect(body.hasMore).toBe(true)
  })

  it.each(['since=not-a-cursor', 'limit=0', 'limit=501', 'limit=abc', 'limit=1.5', 'limit=', 'limit=-1'])(
    'Invalid query (%s) -> 400 invalid_request',
    async (q) => {
      const { get, lines } = setup()
      const res = await get(user(), `/sync/pull?${q}`)
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: string; issues: unknown[] }
      expect(body.error).toBe('invalid_request')
      expect(JSON.stringify(body)).not.toMatch(/not-a-cursor|abc/)
      expect(lines.join('\n')).not.toContain('not-a-cursor')
    },
  )

  it('Query string is not logged', async () => {
    const { push, get, logs, lines } = setup()
    const u = user()
    const pushed = (await (await push(u, { changes: [task()] })).json()) as { cursor: string }
    await get(u, `/sync/pull?since=${encodeURIComponent(pushed.cursor)}`)
    const req = logs().filter((l) => l.route === '/sync/pull')
    expect(req).toHaveLength(1)
    expect(req[0].userId).toBe(u)
    for (const l of lines) expect(l).not.toContain(pushed.cursor)
  })
})

describe('GET /export', () => {
  it('is a download with formatVersion, entities and changes', async () => {
    const { push, get } = setup()
    const u = user()
    await push(u, { changes: [task()] })
    const res = await get(u, '/export')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="exec-dashboard-export-\d{4}-\d{2}-\d{2}\.json"$/,
    )
    const body = (await res.json()) as { formatVersion: number; entities: unknown[]; changes: unknown[] }
    expect(body.formatVersion).toBe(1)
    expect(body.entities).toHaveLength(1)
    expect(body.changes).toHaveLength(1)
  })
})

describe('authentication on data routes', () => {
  it('Invalid credentials do not write', async () => {
    const never = () => {
      throw new Error('store must not be called on 401')
    }
    const calls: string[] = []
    const spy = {
      pushChanges: (...a: unknown[]) => (calls.push('push'), never(), a),
      pullSince: (...a: unknown[]) => (calls.push('pull'), never(), a),
      exportAll: (...a: unknown[]) => (calls.push('export'), never(), a),
    } as unknown as SyncStore
    const { app } = setup(spy)
    for (const authorization of ['Bearer dev:', undefined]) {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (authorization) headers.authorization = authorization
      const res = await app.request('/sync/push', {
        method: 'POST',
        headers,
        body: JSON.stringify({ changes: [task()] }),
      })
      expect(res.status).toBe(401)
      expect((await app.request('/sync/pull', { headers })).status).toBe(401)
      expect((await app.request('/export', { headers })).status).toBe(401)
    }
    expect(calls).toEqual([])
  })

  it('Valid dev token: each user only sees their own data', async () => {
    const { push, get } = setup()
    const alice = user()
    const bob = user()
    const a = task()
    const b = task()
    await push(alice, { changes: [a] })
    await push(bob, { changes: [b] })
    const res = await get(alice, '/sync/pull')
    expect(res.status).toBe(200)
    const body = (await res.json()) as { entities: Array<{ entityId: string }> }
    expect(body.entities.map((e) => e.entityId)).toEqual([a.entityId])
  })
})
