import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { createDbClients, loadConfig } from './config.ts'
import { createLogger } from './logger.ts'
import { useTestTable } from './test/table.ts'
import { version } from './version.ts'

const t = useTestTable()

function build(db: typeof t, tableName: string) {
  const lines: string[] = []
  const logger = createLogger({ version, sink: (l) => lines.push(l) })
  const app = createApp({ db, tableName, logger, version })
  const logs = () => lines.map((l) => JSON.parse(l) as Record<string, unknown>)
  return { app, logs }
}

/** Binds port 0, reads the port, closes it: reliably refused afterwards. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise((resolve) => server.close(resolve))
  return port
}

describe('GET /health', () => {
  it('returns 200 ok with the backend version when the table exists (Data store reachable)', async () => {
    const { app } = build(t, t.tableName)
    const res = await app.request('/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', version })
  })

  it('needs no sign-in and goes through the correlation/log middleware', async () => {
    const { app, logs } = build(t, t.tableName)
    const res = await app.request('/health', { headers: { 'x-correlation-id': 'h-1' } })
    expect(res.headers.get('x-correlation-id')).toBe('h-1')
    expect(logs()).toHaveLength(1)
    expect(logs()[0]).toMatchObject({ route: '/health', status: 200, correlationId: 'h-1' })
  })

  it('returns 503 unavailable within 3 s when the data store is unreachable (Data store unreachable)', async () => {
    const port = await closedPort()
    const db = createDbClients(loadConfig({ DYNAMODB_ENDPOINT: `http://127.0.0.1:${port}` }))
    const { app, logs } = build({ ...db, tableName: t.tableName }, t.tableName)
    const started = performance.now()
    const res = await app.request('/health', { headers: { 'x-correlation-id': 'down-1' } })
    const elapsed = performance.now() - started
    db.client.destroy()

    expect(elapsed).toBeLessThan(3000)
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ status: 'unavailable', version })
    const warns = logs().filter((l) => l.level === 'WARN')
    expect(warns).toHaveLength(1)
    expect(warns[0]).toMatchObject({ correlationId: 'down-1' })
  })

  it('returns 503 within 3 s when the data store accepts connections but never answers', async () => {
    const sockets: Socket[] = []
    const server = createServer((socket) => sockets.push(socket))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const db = createDbClients(loadConfig({ DYNAMODB_ENDPOINT: `http://127.0.0.1:${port}` }))
    const { app } = build({ ...db, tableName: t.tableName }, t.tableName)
    try {
      const started = performance.now()
      const res = await app.request('/health')
      expect(performance.now() - started).toBeLessThan(3000)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ status: 'unavailable', version })
    } finally {
      db.client.destroy()
      sockets.forEach((socket) => socket.destroy())
      server.close()
    }
  })

  it('returns 503 unavailable when the table does not exist (Table missing)', async () => {
    const { app, logs } = build(t, `missing-${randomUUID()}`)
    const res = await app.request('/health', { headers: { 'x-correlation-id': 'miss-1' } })
    expect(res.status).toBe(503)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ status: 'unavailable', version })
    expect(text).not.toMatch(/ResourceNotFound|missing-|Error/)
    const warns = logs().filter((l) => l.level === 'WARN')
    expect(warns).toHaveLength(1)
    expect(warns[0]).toMatchObject({ correlationId: 'miss-1' })
  })
})
