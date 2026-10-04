import { describe, expect, it } from 'vitest'
import { createDbClients, loadConfig } from './config.ts'

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig({})
    expect(c).toMatchObject({ tableName: 'exec-dashboard-local', region: 'eu-north-1', port: 8787 })
  })

  it('supplies dummy local credentials only when a local endpoint is set', () => {
    const c = loadConfig({ DYNAMODB_ENDPOINT: 'http://localhost:8000' })
    expect(c.credentials).toEqual({ accessKeyId: 'local', secretAccessKey: 'local' })
  })

  it('never injects dummy credentials when no endpoint is set', () => {
    const c = loadConfig({})
    expect(c.dynamodbEndpoint).toBeUndefined()
    expect(c.credentials).toBeUndefined()
    // The client falls back to the SDK default chain (no static credentials object).
    const { client } = createDbClients(c)
    expect(client.config.endpoint).toBeUndefined()
    client.destroy()
  })

  it('rejects dummy credentials when no local endpoint is set', () => {
    expect(() => loadConfig({ AWS_ACCESS_KEY_ID: 'local', AWS_SECRET_ACCESS_KEY: 'local' })).toThrow(
      /DYNAMODB_ENDPOINT/,
    )
    expect(() => loadConfig({ AWS_SECRET_ACCESS_KEY: 'local' })).toThrow(/DYNAMODB_ENDPOINT/)
  })

  it('accepts dummy credentials in env when a local endpoint is set', () => {
    expect(() =>
      loadConfig({
        DYNAMODB_ENDPOINT: 'http://localhost:8000',
        AWS_ACCESS_KEY_ID: 'local',
        AWS_SECRET_ACCESS_KEY: 'local',
      }),
    ).not.toThrow()
  })

  it('rejects an invalid endpoint', () => {
    expect(() => loadConfig({ DYNAMODB_ENDPOINT: 'not-a-url' })).toThrow(/DYNAMODB_ENDPOINT/)
  })
})
