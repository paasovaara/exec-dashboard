import { ListTablesCommand } from '@aws-sdk/client-dynamodb'
import { createDbClients, DEFAULT_LOCAL_ENDPOINT, loadConfig } from '../config.ts'

/** Fails (does not skip) the whole run when DynamoDB Local is not up. */
export default async function setup(): Promise<void> {
  const endpoint = process.env.DYNAMODB_ENDPOINT || DEFAULT_LOCAL_ENDPOINT
  const { client } = createDbClients(
    loadConfig({ ...process.env, DYNAMODB_ENDPOINT: endpoint }),
  )
  try {
    await client.send(new ListTablesCommand({ Limit: 1 }), {
      abortSignal: AbortSignal.timeout(3000),
    })
  } catch (err) {
    throw new Error(
      `DynamoDB Local is not reachable at ${endpoint}. Start it with: npm run db:up`,
      { cause: err },
    )
  } finally {
    client.destroy()
  }
}
