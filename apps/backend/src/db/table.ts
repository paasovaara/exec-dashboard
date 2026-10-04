import {
  CreateTableCommand,
  DescribeTableCommand,
  ResourceInUseException,
  type CreateTableCommandInput,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb'

/** Single-table design: PK (hash) + SK (range), on-demand billing. Shared by setup and tests. */
export const tableDefinition = {
  AttributeDefinitions: [
    { AttributeName: 'PK', AttributeType: 'S' },
    { AttributeName: 'SK', AttributeType: 'S' },
  ],
  KeySchema: [
    { AttributeName: 'PK', KeyType: 'HASH' },
    { AttributeName: 'SK', KeyType: 'RANGE' },
  ],
  BillingMode: 'PAY_PER_REQUEST',
} as const satisfies Omit<CreateTableCommandInput, 'TableName'>

export async function waitUntilActive(
  client: DynamoDBClient,
  tableName: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const { Table } = await client.send(new DescribeTableCommand({ TableName: tableName }))
    if (Table?.TableStatus === 'ACTIVE') return
    if (Date.now() > deadline) throw new Error(`Table ${tableName} did not become ACTIVE in time`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

/**
 * Creates the table if missing and waits until ACTIVE. An existing table is
 * success and is left untouched (contents included). Returns whether it was created.
 */
export async function ensureTable(client: DynamoDBClient, tableName: string): Promise<boolean> {
  let created = true
  try {
    await client.send(new CreateTableCommand({ TableName: tableName, ...tableDefinition }))
  } catch (err) {
    if (!(err instanceof ResourceInUseException)) throw err
    created = false
  }
  await waitUntilActive(client, tableName)
  return created
}
