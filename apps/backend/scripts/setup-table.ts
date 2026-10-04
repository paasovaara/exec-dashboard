import { ListTablesCommand } from '@aws-sdk/client-dynamodb'
import { createDbClients, DEFAULT_LOCAL_ENDPOINT, loadConfig } from '../src/config.ts'
import { ensureTable } from '../src/db/table.ts'

/** Local dev defaults to DynamoDB Local unless an endpoint is given. */
const config = loadConfig({
  ...process.env,
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_ENDPOINT || DEFAULT_LOCAL_ENDPOINT,
})
const { client } = createDbClients(config)

const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND'])

/** True for "server not up yet" errors, including those nested in AggregateError or cause. */
function isConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  const code = (err as NodeJS.ErrnoException).code
  if (code && CONNECTION_CODES.has(code)) return true
  if (err instanceof AggregateError && err.errors.some(isConnectionError)) return true
  return err.cause !== undefined && isConnectionError(err.cause)
}

// DynamoDB Local may still be starting; retry the connection for up to ~30s.
async function waitForConnection(): Promise<void> {
  const deadline = Date.now() + 30_000
  for (;;) {
    try {
      await client.send(new ListTablesCommand({ Limit: 1 }))
      return
    } catch (err) {
      if (!isConnectionError(err)) throw err
      if (Date.now() > deadline) {
        throw new Error(
          `DynamoDB is not reachable at ${config.dynamodbEndpoint}. Start it with: npm run db:up`,
          { cause: err },
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
}

try {
  await waitForConnection()
  const created = await ensureTable(client, config.tableName)
  console.log(`Table ${config.tableName} ${created ? 'created' : 'already exists'}`)
} finally {
  client.destroy()
}
