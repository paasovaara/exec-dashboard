import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { DeleteTableCommand, DescribeTableCommand } from '@aws-sdk/client-dynamodb'
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import { afterAll, describe, expect, it } from 'vitest'
import { createDbClients, DEFAULT_LOCAL_ENDPOINT, loadConfig } from '../src/config.ts'
import { ensureTable, tableDefinition } from '../src/db/table.ts'
import { useTestTable } from '../src/test/table.ts'

const execFileAsync = promisify(execFile)
const endpoint = process.env.DYNAMODB_ENDPOINT || DEFAULT_LOCAL_ENDPOINT
const { client, doc } = createDbClients(loadConfig({ DYNAMODB_ENDPOINT: endpoint }))
afterAll(() => client.destroy())

/** Env for the real command: no AWS credentials from env, profile or shared files. */
function credentialFreeEnv(tableName: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DYNAMODB_ENDPOINT: endpoint, TABLE_NAME: tableName }
  for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE']) {
    delete env[k]
  }
  env.AWS_SHARED_CREDENTIALS_FILE = '/nonexistent/credentials'
  env.AWS_CONFIG_FILE = '/nonexistent/config'
  return env
}

/** Runs `tsx scripts/setup-table.ts` (no shell) and resolves with its exit code. */
async function runSetup(tableName: string): Promise<number> {
  try {
    await execFileAsync('npx', ['tsx', 'scripts/setup-table.ts'], { env: credentialFreeEnv(tableName) })
    return 0
  } catch (err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'number') return code
    throw err
  }
}

describe('setup command (local-dev-environment)', () => {
  const tableName = `test-setup-${randomUUID()}`
  afterAll(async () => {
    await client.send(new DeleteTableCommand({ TableName: tableName }))
  })

  it('First-time setup (also No cloud credentials needed): exits 0 and creates PK/SK on-demand table', async () => {
    await expect(client.send(new DescribeTableCommand({ TableName: tableName }))).rejects.toThrow()
    expect(await runSetup(tableName)).toBe(0)
    const { Table } = await client.send(new DescribeTableCommand({ TableName: tableName }))
    expect(Table?.TableStatus).toBe('ACTIVE')
    expect(Table?.KeySchema).toEqual(tableDefinition.KeySchema)
    expect(Table?.BillingModeSummary?.BillingMode).toBe('PAY_PER_REQUEST')
  })

  it('Re-running setup: exits 0, contents and key schema unchanged', async () => {
    const item = { PK: 'a', SK: 'b', value: 42 }
    await doc.send(new PutCommand({ TableName: tableName, Item: item }))
    expect(await runSetup(tableName)).toBe(0)
    const got = await doc.send(new GetCommand({ TableName: tableName, Key: { PK: 'a', SK: 'b' } }))
    expect(got.Item).toEqual(item)
    const { Table } = await client.send(new DescribeTableCommand({ TableName: tableName }))
    expect(Table?.KeySchema).toEqual(tableDefinition.KeySchema)
  })

  it('exits non-zero when DYNAMODB_ENDPOINT is invalid', async () => {
    const env = { ...credentialFreeEnv(tableName), DYNAMODB_ENDPOINT: 'not-a-url' }
    await expect(
      execFileAsync('npx', ['tsx', 'scripts/setup-table.ts'], { env }),
    ).rejects.toMatchObject({ code: 1 })
  })
})

describe('ensureTable', () => {
  const t = useTestTable()
  it('is idempotent and preserves contents', async () => {
    await doc.send(new PutCommand({ TableName: t.tableName, Item: { PK: 'x', SK: 'y' } }))
    expect(await ensureTable(t.client, t.tableName)).toBe(false)
    const got = await doc.send(new GetCommand({ TableName: t.tableName, Key: { PK: 'x', SK: 'y' } }))
    expect(got.Item).toEqual({ PK: 'x', SK: 'y' })
  })
})
