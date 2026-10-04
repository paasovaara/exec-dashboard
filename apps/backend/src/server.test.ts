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

  it('rejects when the port is already in use with EADDRINUSE code', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    // Start first server on a random port
    const server1 = await startServer({ config, port: 0 })
    const port = server1.port

    try {
      // Try to start second server on the same port — should reject with EADDRINUSE
      await expect(startServer({ config, port })).rejects.toMatchObject({ code: 'EADDRINUSE' })
    } finally {
      await server1.close()
    }
  })

  it('logs server errors after binding (e.g., EMFILE on accept)', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    const lines: string[] = []
    const result = await startServer({
      config,
      port: 0,
      loggerOptions: { version, sink: (l) => lines.push(l) },
    })

    try {
      // Emit an error on the server after binding — should be logged, not dropped
      const testError = new Error('test error after bind')
      ;(testError as NodeJS.ErrnoException).code = 'EMFILE'
      result.server.emit('error', testError)

      // Give the error handler time to log
      await new Promise((resolve) => setImmediate(resolve))

      // Verify error was logged at ERROR level
      const logs = lines.map((l) => JSON.parse(l) as Record<string, unknown>)
      const errorLog = logs.find((l) => l.message === 'server error' && l.level === 'ERROR')
      expect(errorLog).toBeDefined()
      expect(errorLog).toMatchObject({
        message: 'server error',
        level: 'ERROR',
        error: { name: 'Error', message: 'test error after bind', code: 'EMFILE' },
      })
    } finally {
      await result.close()
    }
  })

  it('close() resolves cleanly', async () => {
    const config = loadConfig({
      ...process.env,
      TABLE_NAME: table.tableName,
      DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000',
    })

    const result = await startServer({ config, port: 0 })
    expect(result.port).toBeGreaterThan(0)

    // Should resolve without throwing
    await expect(result.close()).resolves.toBeUndefined()
  })
})
