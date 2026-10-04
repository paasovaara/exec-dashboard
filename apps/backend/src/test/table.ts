import { randomUUID } from 'node:crypto'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { afterAll, beforeAll } from 'vitest'
import { createDbClients, DEFAULT_LOCAL_ENDPOINT, loadConfig, type DbClients } from '../config.ts'
import { ensureTable } from '../db/table.ts'

export interface TestTable extends DbClients {
  tableName: string
}

/**
 * Registers beforeAll/afterAll that create and delete a random per-file table,
 * so test files (and repeated runs) never share or depend on leftover data.
 * Use the returned object inside tests; it is populated once beforeAll has run.
 */
export function useTestTable(): TestTable {
  const config = loadConfig({
    ...process.env,
    DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || DEFAULT_LOCAL_ENDPOINT,
  })
  const tableName = `test-${randomUUID()}`
  const clients = createDbClients(config)

  beforeAll(async () => {
    await ensureTable(clients.client, tableName)
  })
  afterAll(async () => {
    try {
      await clients.client.send(new DeleteTableCommand({ TableName: tableName }))
    } finally {
      clients.client.destroy()
    }
  })

  return { ...clients, tableName }
}
