import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { z } from 'zod'

const DUMMY_CREDENTIAL = 'local'
export const DEFAULT_LOCAL_ENDPOINT = 'http://localhost:8000'

const envSchema = z.object({
  DYNAMODB_ENDPOINT: z.string().url().optional(),
  TABLE_NAME: z.string().min(1).default('exec-dashboard-local'),
  AWS_REGION: z.string().min(1).default('eu-north-1'),
  AUTH_MODE: z.enum(['dev']).optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
})

export interface Config {
  /** Set only for local development/tests (DynamoDB Local). Unset means real AWS. */
  dynamodbEndpoint: string | undefined
  tableName: string
  region: string
  port: number
  /** Sign-in mode. Unset means no authenticator: every protected route returns 401. */
  authMode: 'dev' | undefined
  /**
   * Static dummy credentials, present ONLY when a local endpoint is configured
   * (DynamoDB Local accepts anything). Never set against real AWS, which would
   * reject them; there the SDK default credential chain is used.
   */
  credentials: { accessKeyId: string; secretAccessKey: string } | undefined
}

/** Reads and validates env once at the edge. Pass an env object to avoid touching process.env. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.parse({
    DYNAMODB_ENDPOINT: env.DYNAMODB_ENDPOINT || undefined,
    TABLE_NAME: env.TABLE_NAME || undefined,
    AWS_REGION: env.AWS_REGION || undefined,
    PORT: env.PORT || undefined,
    AUTH_MODE: env.AUTH_MODE || undefined,
  })
  // Dummy credentials are only valid against DynamoDB Local; real AWS would reject them,
  // so fail fast instead of letting a misconfigured env reach the cloud.
  if (
    !parsed.DYNAMODB_ENDPOINT &&
    (env.AWS_ACCESS_KEY_ID === DUMMY_CREDENTIAL || env.AWS_SECRET_ACCESS_KEY === DUMMY_CREDENTIAL)
  ) {
    throw new Error(
      'Dummy local AWS credentials are set but DYNAMODB_ENDPOINT is not. ' +
        'Set DYNAMODB_ENDPOINT for local development, or unset AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY.',
    )
  }
  return {
    dynamodbEndpoint: parsed.DYNAMODB_ENDPOINT,
    tableName: parsed.TABLE_NAME,
    region: parsed.AWS_REGION,
    port: parsed.PORT,
    authMode: parsed.AUTH_MODE,
    credentials: parsed.DYNAMODB_ENDPOINT
      ? { accessKeyId: DUMMY_CREDENTIAL, secretAccessKey: DUMMY_CREDENTIAL }
      : undefined,
  }
}

export interface DbClients {
  client: DynamoDBClient
  doc: DynamoDBDocumentClient
}

/** Builds the DynamoDB client + DocumentClient; tests point it at other endpoints/tables. */
export function createDbClients(
  config: Pick<Config, 'dynamodbEndpoint' | 'region' | 'credentials'>,
): DbClients {
  const client = new DynamoDBClient({
    region: config.region,
    ...(config.dynamodbEndpoint ? { endpoint: config.dynamodbEndpoint } : {}),
    ...(config.credentials ? { credentials: config.credentials } : {}),
  })
  const doc = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  })
  return { client, doc }
}
