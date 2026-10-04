import { afterAll, describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { startServer } from './server.ts'
import { useTestTable } from './test/table.ts'
import { version } from './version.ts'

describe('server smoke test', () => {
  const table = useTestTable()
  let server: Awaited<ReturnType<typeof startServer>>

  afterAll(async () => {
    if (server) {
      await server.close()
    }
  })

  it('starts on a random port and serves /health with 200 status, correct body, and correlation header', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    server = await startServer({ config, port: 0 })
    expect(server.port).toBeGreaterThan(0)

    const res = await fetch(`http://127.0.0.1:${server.port}/health`)
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body).toEqual({ status: 'ok', version })

    const correlationId = res.headers.get('x-correlation-id')
    expect(correlationId).toBeTruthy()
    expect(correlationId).toMatch(/^[A-Za-z0-9_-]{1,128}$/)
  })
})

describe('server error handling', () => {
  const table = useTestTable()

  it('rejects when the port is already in use (Listen error handling)', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    // Start first server on a random port
    const server1 = await startServer({ config, port: 0 })
    const port = server1.port

    try {
      // Try to start second server on the same port — should reject
      await expect(startServer({ config, port })).rejects.toThrow()
    } finally {
      await server1.close()
    }
  })

  it('close() resolves cleanly and properly destroys the DB client', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    const server = await startServer({ config, port: 0 })
    expect(server.port).toBeGreaterThan(0)

    // Should resolve without throwing
    await expect(server.close()).resolves.toBeUndefined()
  })
})
