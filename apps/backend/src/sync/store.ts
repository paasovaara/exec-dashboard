import { randomUUID } from 'node:crypto'
import {
  BatchGetCommand,
  type BatchGetCommandOutput,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb'
import {
  ChangeSchema,
  CREATE_REQUIRED_KEYS,
  EntityStateSchema,
  EntityTypeSchema,
  applyChange,
  toSnapshot,
  zodIssuesToWire,
  type Change,
  type EntityState,
  type EntityType,
  type ExportData,
  type PushResult,
  type Snapshot,
  type WireIssue,
} from '@exec-dashboard/shared'
import { z } from 'zod'
import { decodeCursor, encodeCursor, MAX_SEQ } from './cursor.ts'

/*
 * DynamoDB sync store (design §3–§6). Every item lives in partition `USER#<userId>`:
 *
 *   META#seq                    { seq }                                   per-user counter
 *   ENT#<entityType>#<entityId> { entityType, entityId, seq, state }      state = JSON(EntityState)
 *   CHG#<seq, 12-digit padded>  { seq, receivedAt, entityType, entityId, changeId, change }
 *                                                                         change = JSON(Change)
 *   CID#<changeId>              { seq }                                   idempotency record
 *
 * `state` and `change` are stored as JSON strings rather than native maps: client-controlled
 * `metadata` objects can nest deeper than DynamoDB's 32-level limit or hold numbers outside its
 * number range, which would otherwise turn a valid change into a write error. `entityType`/
 * `entityId` are duplicated as top-level attributes so pull can project them cheaply.
 * Everything read back is schema-validated so a malformed item fails loudly instead of leaking.
 */

const MAX_ATTEMPTS = 5
const PULL_MAX_SCAN = 1000
const BATCH_GET_MAX_KEYS = 100
const BATCH_GET_MAX_ATTEMPTS = 8
const SEQ_DIGITS = 12

export interface SyncStoreDeps {
  doc: Pick<DynamoDBDocumentClient, 'send'>
  tableName: string
}

export interface SyncStoreOptions {
  /** Attempts per change before giving up with StoreBusyError (default 5, design §4). */
  maxAttempts?: number
  /** Backoff between attempts; injectable for tests. */
  sleep?: (ms: number) => Promise<void>
}

export interface PushOutcome {
  results: PushResult[]
  cursor: string
}

export interface PullOutcome {
  entities: Snapshot[]
  cursor: string
  hasMore: boolean
}

/**
 * The per-user counter stayed contended for every attempt (or BatchGet kept returning
 * unprocessed keys). Routes map this to 503 `{"error":"busy"}`.
 *
 * For push, `results` holds the final results of changes `[0, failedIndex)`, which are already
 * applied/duplicate/rejected and stay that way; changes from `failedIndex` on were not applied and
 * the client re-sends them (idempotent by changeId).
 */
export class StoreBusyError extends Error {
  constructor(
    readonly results: PushResult[] = [],
    readonly failedIndex?: number,
  ) {
    super('Store busy')
    this.name = 'StoreBusyError'
  }
}

/** A stored item failed validation. Carries no item content. */
export class StoreCorruptionError extends Error {
  constructor(kind: string) {
    super(`Malformed stored ${kind} item`)
    this.name = 'StoreCorruptionError'
  }
}

const SeqSchema = z.number().int().min(0).max(MAX_SEQ)
const MetaItemSchema = z.object({ seq: SeqSchema })
const CidItemSchema = z.object({ seq: SeqSchema.min(1) })
const EntItemSchema = z.object({
  entityType: EntityTypeSchema,
  entityId: z.string(),
  state: z.string(),
})
const ChgRefSchema = z.object({ seq: SeqSchema.min(1), entityType: EntityTypeSchema, entityId: z.string() })
const ChgItemSchema = ChgRefSchema.extend({ receivedAt: z.string().datetime(), change: z.string() })

/**
 * Structural check for history read back by export: envelope keys and types only, unknown keys
 * kept. Deliberately NOT the current ChangeSchema, so history accepted under older (looser) rules
 * always exports even if validation is tightened later. Broken items still fail loudly.
 */
const StoredChangeSchema = z
  .object({
    changeId: z.string(),
    deviceId: z.string(),
    hlc: z.object({ wallMs: z.number(), counter: z.number() }).passthrough(),
    entityType: EntityTypeSchema,
    entityId: z.string(),
    op: z.enum(['upsert', 'delete']),
    fields: z.record(z.unknown()).optional(),
    links: z.record(z.unknown()).optional(),
  })
  .passthrough()
export type StoredChange = z.infer<typeof StoredChangeSchema>

/** Export as built by the store; `changes[].change` is structurally (not strictly) validated. */
export type ExportOutcome = Omit<ExportData, 'changes'> & {
  changes: Array<{ change: StoredChange; seq: number; receivedAt: string }>
}

function parseItem<T>(schema: z.ZodType<T>, item: unknown, kind: string): T {
  const r = schema.safeParse(item)
  if (!r.success) throw new StoreCorruptionError(kind)
  return r.data
}

function parseJson<T>(schema: z.ZodType<T>, text: string, kind: string): T {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw new StoreCorruptionError(kind)
  }
  return parseItem(schema, value, kind)
}

const pk = (userId: string) => `USER#${userId}`
const META_SK = 'META#seq'
const entSk = (t: EntityType, id: string) => `ENT#${t}#${id}`
const chgSk = (seq: number) => `CHG#${String(seq).padStart(SEQ_DIGITS, '0')}`
const cidSk = (changeId: string) => `CID#${changeId}`
const CHG_LAST_SK = chgSk(MAX_SEQ)

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** Small jittered backoff, 10–100 ms (not security-relevant randomness). */
const jitter = () => 10 + Math.floor(Math.random() * 91)

/**
 * A cancelled transaction, or one that collided with another in-flight transaction on the same
 * items (TransactionInProgressException). For the latter we cannot be sure nothing committed; the
 * retry is still safe because the loop restarts at step 1: a commit that did land is found by the
 * CID# re-read (duplicate), and the counter condition (`seq = n`) rejects any stale write.
 */
function isTransactionCanceled(err: unknown): err is { CancellationReasons?: Array<{ Code?: string }> } {
  return (
    err instanceof Error &&
    (err.name === 'TransactionCanceledException' || err.name === 'TransactionInProgressException')
  )
}

type ApplyOutcome =
  | { status: 'applied' | 'duplicate'; seq: number }
  | { status: 'rejected'; error: 'incomplete_entity'; issues: WireIssue[] }

class AttemptsExhausted extends Error {}

/** Only key NAMES are reported, never values. */
function missingFieldIssues(change: Change): WireIssue[] {
  const fields = (change.fields ?? {}) as Record<string, unknown>
  const required: readonly string[] = CREATE_REQUIRED_KEYS[change.entityType]
  const missing = required.filter((k) => !Object.hasOwn(fields, k) || fields[k] === null || fields[k] === undefined)
  if (missing.length === 0) return [{ path: 'fields', message: 'Missing required fields for a new entity' }]
  return missing.map((k) => ({ path: `fields.${k}`, message: 'Required to create a new entity' }))
}

export function createSyncStore(deps: SyncStoreDeps, options: SyncStoreOptions = {}) {
  const { doc, tableName } = deps
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS
  const sleep = options.sleep ?? defaultSleep

  async function readSeq(p: string): Promise<number> {
    const { Item } = await doc.send(
      new GetCommand({ TableName: tableName, Key: { PK: p, SK: META_SK }, ConsistentRead: true }),
    )
    return Item ? parseItem(MetaItemSchema, Item, 'counter').seq : 0
  }

  async function readCid(p: string, changeId: string): Promise<number | undefined> {
    const { Item } = await doc.send(
      new GetCommand({ TableName: tableName, Key: { PK: p, SK: cidSk(changeId) }, ConsistentRead: true }),
    )
    return Item ? parseItem(CidItemSchema, Item, 'idempotency').seq : undefined
  }

  async function readEntity(p: string, t: EntityType, id: string): Promise<EntityState | undefined> {
    const { Item } = await doc.send(
      new GetCommand({ TableName: tableName, Key: { PK: p, SK: entSk(t, id) }, ConsistentRead: true }),
    )
    if (!Item) return undefined
    return parseJson(EntityStateSchema, parseItem(EntItemSchema, Item, 'entity').state, 'entity')
  }

  /** Design §4: one optimistic transaction per change, serialized by the per-user counter. */
  async function applyOne(p: string, change: Change): Promise<ApplyOutcome> {
    for (let attempt = 1; ; attempt++) {
      const existing = await readCid(p, change.changeId)
      if (existing !== undefined) return { status: 'duplicate', seq: existing }

      // Order matters: read the counter FIRST, then the entity. Any commit that lands after the
      // counter read bumps META#seq, so our `seq = n` condition fails and we retry. Reading both in
      // parallel could see a stale entity with a fresh counter and silently overwrite a concurrent
      // commit (lost update).
      const n = await readSeq(p)
      const state = await readEntity(p, change.entityType, change.entityId)
      const seq = n + 1
      if (seq > MAX_SEQ) throw new RangeError('Sequence space exhausted')
      const merged = applyChange(state, change, seq)
      if (!merged.ok) return { status: 'rejected', error: 'incomplete_entity', issues: missingFieldIssues(change) }

      try {
        await doc.send(
          new TransactWriteCommand({
            // Fresh per attempt (attempts differ in seq/receivedAt). The SDK reuses it on its own
            // internal retries, so a retry of an already committed attempt succeeds idempotently.
            // Not derived from changeId: two concurrent requests with the same changeId must not
            // share a token, or both would report `applied`.
            ClientRequestToken: randomUUID(),
            TransactItems: [
              {
                Put: {
                  TableName: tableName,
                  Item: { PK: p, SK: META_SK, seq },
                  ...(n === 0
                    ? { ConditionExpression: 'attribute_not_exists(PK)' }
                    : {
                        ConditionExpression: '#seq = :n',
                        ExpressionAttributeNames: { '#seq': 'seq' },
                        ExpressionAttributeValues: { ':n': n },
                      }),
                },
              },
              {
                Put: {
                  TableName: tableName,
                  Item: { PK: p, SK: cidSk(change.changeId), seq },
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
              {
                Put: {
                  TableName: tableName,
                  Item: {
                    PK: p,
                    SK: chgSk(seq),
                    seq,
                    receivedAt: new Date().toISOString(),
                    entityType: change.entityType,
                    entityId: change.entityId,
                    changeId: change.changeId,
                    change: JSON.stringify(change),
                  },
                  // History is append-only; the counter condition already guarantees this.
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
              {
                Put: {
                  TableName: tableName,
                  Item: {
                    PK: p,
                    SK: entSk(change.entityType, change.entityId),
                    entityType: change.entityType,
                    entityId: change.entityId,
                    seq,
                    state: JSON.stringify(merged.state),
                  },
                },
              },
            ],
          }),
        )
        return { status: 'applied', seq }
      } catch (err) {
        if (!isTransactionCanceled(err)) throw err
        // Reasons are ordered like TransactItems; index 1 is the CID# put. If reasons are
        // missing, fall back to re-reading CID#.
        const reasons = err.CancellationReasons
        if (reasons === undefined || reasons[1]?.Code === 'ConditionalCheckFailed') {
          const dup = await readCid(p, change.changeId)
          if (dup !== undefined) return { status: 'duplicate', seq: dup }
        }
        if (attempt >= maxAttempts) throw new AttemptsExhausted()
        await sleep(jitter())
      }
    }
  }

  /**
   * Processes `changes` in order. Each is validated (`validation_failed`), merged
   * (`incomplete_entity` for an incomplete create) and, if accepted, written atomically with its
   * history entry and idempotency record. Rejected changes are not stored. Throws StoreBusyError
   * (carrying the results so far) if a change could not be written within `maxAttempts`.
   */
  async function pushChanges(userId: string, changes: unknown[]): Promise<PushOutcome> {
    const p = pk(userId)
    const results: PushResult[] = []
    for (const [index, raw] of changes.entries()) {
      const submittedId =
        typeof raw === 'object' && raw !== null && typeof (raw as { changeId?: unknown }).changeId === 'string'
          ? (raw as { changeId: string }).changeId
          : undefined
      const idPart = submittedId === undefined ? {} : { changeId: submittedId }
      let parsed: ReturnType<typeof ChangeSchema.safeParse>
      try {
        parsed = ChangeSchema.safeParse(raw)
      } catch {
        // Defensive: validation must never take down the batch (earlier changes are applied).
        results.push({
          index,
          ...idPart,
          status: 'rejected',
          error: 'validation_failed',
          issues: [{ path: '', message: 'Invalid change' }],
        })
        continue
      }
      if (!parsed.success) {
        results.push({
          index,
          ...idPart,
          status: 'rejected',
          error: 'validation_failed',
          issues: zodIssuesToWire(parsed.error),
        })
        continue
      }
      let outcome: ApplyOutcome
      try {
        outcome = await applyOne(p, parsed.data)
      } catch (err) {
        if (err instanceof AttemptsExhausted) throw new StoreBusyError(results, index)
        throw err
      }
      results.push({ index, ...idPart, ...outcome })
    }
    return { results, cursor: encodeCursor(await readSeq(p)) }
  }

  async function changeExistsAfter(p: string, seq: number): Promise<boolean> {
    if (seq >= MAX_SEQ) return false
    const { Items } = await doc.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':pk': p, ':from': chgSk(seq + 1), ':to': CHG_LAST_SK },
        ProjectionExpression: 'SK',
        ConsistentRead: true,
        Limit: 1,
      }),
    )
    return (Items?.length ?? 0) > 0
  }

  async function batchGetEntities(p: string, refs: Array<{ entityType: EntityType; entityId: string }>) {
    const states = new Map<string, EntityState>()
    for (let i = 0; i < refs.length; i += BATCH_GET_MAX_KEYS) {
      let keys: Array<Record<string, unknown>> | undefined = refs
        .slice(i, i + BATCH_GET_MAX_KEYS)
        .map((r) => ({ PK: p, SK: entSk(r.entityType, r.entityId) }))
      for (let attempt = 1; keys && keys.length > 0; attempt++) {
        if (attempt > BATCH_GET_MAX_ATTEMPTS) throw new StoreBusyError()
        if (attempt > 1) await sleep(jitter())
        const out: BatchGetCommandOutput = await doc.send(
          new BatchGetCommand({ RequestItems: { [tableName]: { Keys: keys, ConsistentRead: true } } }),
        )
        for (const item of out.Responses?.[tableName] ?? []) {
          const ent = parseItem(EntItemSchema, item, 'entity')
          states.set(entSk(ent.entityType, ent.entityId), parseJson(EntityStateSchema, ent.state, 'entity'))
        }
        keys = out.UnprocessedKeys?.[tableName]?.Keys
      }
    }
    return states
  }

  /**
   * Design §5. Scans `CHG#` after `since` (at most 1,000 items), collecting distinct entities in
   * first-seen order. Scanning stops right BEFORE the change that would add entity `limit + 1`,
   * so `cursor` (seq of the last change consumed) never skips an entity: every change at or
   * below the cursor belongs to a returned entity, whose snapshot reflects at least that change.
   * Repeat changes of an already-collected entity are consumed without adding a duplicate.
   * Throws InvalidCursorError for a malformed cursor.
   */
  async function pullSince(userId: string, cursor: string | undefined, limit: number): Promise<PullOutcome> {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer')
    const since = cursor === undefined ? 0 : decodeCursor(cursor)
    const p = pk(userId)
    const refs = new Map<string, { entityType: EntityType; entityId: string }>()
    let last = since
    let scanned = 0
    let stoppedAtNewEntity = false
    let exhausted = since >= MAX_SEQ
    let startKey: Record<string, unknown> | undefined

    scan: while (!exhausted && scanned < PULL_MAX_SCAN) {
      const page = await doc.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
          ExpressionAttributeNames: { '#seq': 'seq', '#t': 'entityType', '#id': 'entityId' },
          ExpressionAttributeValues: { ':pk': p, ':from': chgSk(since + 1), ':to': CHG_LAST_SK },
          ProjectionExpression: '#seq, #t, #id',
          ConsistentRead: true,
          Limit: PULL_MAX_SCAN - scanned,
          ExclusiveStartKey: startKey,
        }),
      )
      for (const item of page.Items ?? []) {
        const ref = parseItem(ChgRefSchema, item, 'change')
        const key = entSk(ref.entityType, ref.entityId)
        if (!refs.has(key)) {
          if (refs.size >= limit) {
            stoppedAtNewEntity = true
            break scan
          }
          refs.set(key, { entityType: ref.entityType, entityId: ref.entityId })
        }
        last = ref.seq
        scanned++
      }
      startKey = page.LastEvaluatedKey
      if (!startKey) exhausted = true
    }

    const states = await batchGetEntities(p, [...refs.values()])
    const entities = [...refs.entries()].map(([key, ref]) => {
      const state = states.get(key)
      // The entity item is written in the same transaction as its change, so this is corruption.
      if (!state) throw new StoreCorruptionError('entity')
      return toSnapshot(ref.entityType, ref.entityId, state)
    })
    const hasMore = stoppedAtNewEntity ? true : exhausted ? false : await changeExistsAfter(p, last)
    return { entities, cursor: encodeCursor(last), hasMore }
  }

  async function queryAll(p: string, prefix: string): Promise<Array<Record<string, unknown>>> {
    const items: Array<Record<string, unknown>> = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await doc.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
          ExpressionAttributeValues: { ':pk': p, ':prefix': prefix },
          ConsistentRead: true,
          ExclusiveStartKey: startKey,
        }),
      )
      items.push(...(page.Items ?? []))
      startKey = page.LastEvaluatedKey
    } while (startKey)
    return items
  }

  /**
   * Design §6. History is read first and `cursor` is the seq of its last entry; entities are read
   * afterwards, so they are at least as new as the cursor. Seqs are committed in order (counter
   * condition), so the history read is always a gap-free prefix.
   */
  async function exportAll(userId: string): Promise<ExportOutcome> {
    const p = pk(userId)
    const changes = (await queryAll(p, 'CHG#')).map((item) => {
      const c = parseItem(ChgItemSchema, item, 'change')
      return { change: parseJson(StoredChangeSchema, c.change, 'change'), seq: c.seq, receivedAt: c.receivedAt }
    })
    const entities = (await queryAll(p, 'ENT#')).map((item) => {
      const ent = parseItem(EntItemSchema, item, 'entity')
      return toSnapshot(ent.entityType, ent.entityId, parseJson(EntityStateSchema, ent.state, 'entity'))
    })
    return {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      cursor: encodeCursor(changes.at(-1)?.seq ?? 0),
      entities,
      changes,
    }
  }

  return { pushChanges, pullSince, exportAll }
}

export type SyncStore = ReturnType<typeof createSyncStore>
