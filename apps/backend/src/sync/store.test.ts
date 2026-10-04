import { randomUUID } from 'node:crypto'
import { GetCommand, PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { ExportSchema, PullResponseSchema, PushResponseSchema, type Snapshot } from '@exec-dashboard/shared'
import { describe, expect, it } from 'vitest'
import { useTestTable } from '../test/table.ts'
import { decodeCursor, encodeCursor, InvalidCursorError } from './cursor.ts'
import { createSyncStore, StoreBusyError, StoreCorruptionError, type SyncStore } from './store.ts'

const t = useTestTable()
let store: SyncStore
const getStore = () => (store ??= createSyncStore({ doc: t.doc, tableName: t.tableName }))
const user = () => `user-${randomUUID()}`

type Over = Record<string, unknown>
let wall = 1000
/** A wire change with a fresh changeId and a monotonically increasing clock unless overridden. */
function change(over: Over): Over {
  return {
    changeId: randomUUID(),
    deviceId: 'dev-a',
    hlc: { wallMs: ++wall, counter: 0 },
    entityType: 'task',
    entityId: randomUUID(),
    op: 'upsert',
    ...over,
  }
}
const taskFields = { title: 'T', urgency: true, importance: false }
const newTask = (over: Over = {}) => change({ fields: taskFields, ...over })

async function pushOk(userId: string, changes: unknown[]) {
  const out = await getStore().pushChanges(userId, changes)
  expect(PushResponseSchema.safeParse(out).success).toBe(true)
  return out
}

/** Follows the cursor from the beginning until hasMore is false. */
async function pullAll(userId: string, limit: number, since?: string) {
  const pages: Array<{ entities: Snapshot[]; cursor: string; hasMore: boolean }> = []
  let cursor = since
  for (let i = 0; i < 100; i++) {
    const page = await getStore().pullSince(userId, cursor, limit)
    expect(PullResponseSchema.safeParse(page).success).toBe(true)
    pages.push(page)
    cursor = page.cursor
    if (!page.hasMore) return pages
  }
  throw new Error('pull did not terminate')
}

describe('cursor', () => {
  it('round-trips, encodes 0 for "nothing yet", and is opaque', () => {
    expect(decodeCursor(encodeCursor(0))).toBe(0)
    expect(decodeCursor(encodeCursor(123456))).toBe(123456)
    expect(encodeCursor(5)).toMatch(/^v1\.[A-Za-z0-9_-]+$/)
  })

  it.each([
    'not-a-cursor',
    'v1.',
    'v1.!!!',
    'v1.%%%garbage',
    'v2.' + Buffer.from('5').toString('base64url'),
    'v1.' + Buffer.from('-1').toString('base64url'),
    'v1.' + Buffer.from('1.5').toString('base64url'),
    'v1.' + Buffer.from('abc').toString('base64url'),
    'v1.' + Buffer.from('007').toString('base64url'),
    'v1.' + Buffer.from('1e3').toString('base64url'),
    'v1.' + Buffer.from('9999999999999').toString('base64url'),
    'v1.' + Buffer.from('5').toString('base64'), // padded (non-canonical) form "NQ=="
  ])('rejects malformed cursor %s', (bad) => {
    expect(() => decodeCursor(bad)).toThrow(InvalidCursorError)
  })

  it('pullSince rejects an invalid cursor with InvalidCursorError', async () => {
    await expect(getStore().pullSince(user(), 'not-a-cursor', 10)).rejects.toBeInstanceOf(InvalidCursorError)
  })
})

describe('pushChanges', () => {
  it('batch applied in order with strictly increasing seq', async () => {
    const u = user()
    const changes = [newTask(), newTask(), newTask()]
    const { results, cursor } = await pushOk(u, changes)
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied'])
    expect(results.map((r) => r.index)).toEqual([0, 1, 2])
    expect(results.map((r) => r.changeId)).toEqual(changes.map((c) => c.changeId))
    const seqs = results.map((r) => (r.status === 'applied' ? r.seq : NaN))
    expect(seqs).toEqual([1, 2, 3])
    expect(decodeCursor(cursor)).toBe(3)
  })

  it('re-sent change is a duplicate with the same seq; history has one entry; entity unchanged', async () => {
    const u = user()
    const c = newTask()
    const first = await pushOk(u, [c])
    const before = await getStore().pullSince(u, undefined, 10)
    const second = await pushOk(u, [c])
    expect(first.results[0]).toMatchObject({ status: 'applied', seq: 1 })
    expect(second.results[0]).toEqual({ index: 0, changeId: c.changeId, status: 'duplicate', seq: 1 })
    expect(second.cursor).toBe(first.cursor)
    const after = await getStore().pullSince(u, undefined, 10)
    expect(after.entities).toEqual(before.entities)
    const exp = await getStore().exportAll(u)
    expect(exp.changes.filter((h) => h.change.changeId === c.changeId)).toHaveLength(1)
  })

  it('rejected change does not block the batch and is not stored', async () => {
    const u = user()
    const bad = change({ entityType: 'person', fields: { firstname: 'a', lastname: 'b', ragStatus: 'red' } })
    const { results } = await pushOk(u, [newTask(), bad, newTask()])
    expect(results.map((r) => r.status)).toEqual(['applied', 'rejected', 'applied'])
    expect(results[1]).toMatchObject({ index: 1, changeId: bad.changeId, error: 'validation_failed' })
    expect(results[1].status === 'rejected' && results[1].issues).toContainEqual({
      path: 'fields.ragStatus',
      message: 'Unknown field',
    })
    expect(results[2]).toMatchObject({ seq: 2 })
    const exp = await getStore().exportAll(u)
    expect(exp.changes.map((h) => h.change.changeId)).toEqual([results[0].changeId, results[2].changeId])
    expect(exp.entities).toHaveLength(2)
  })

  it('rejects non-object input and only echoes a string changeId', async () => {
    const u = user()
    const { results } = await pushOk(u, [42, { changeId: 7 }, { changeId: 'not-a-uuid' }])
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(results[0]).not.toHaveProperty('changeId')
    expect(results[1]).not.toHaveProperty('changeId')
    expect(results[2].changeId).toBe('not-a-uuid')
  })

  it('create without required field is rejected with incomplete_entity and not stored', async () => {
    const u = user()
    const c = change({ fields: { title: 'secret-marker' } })
    const { results, cursor } = await pushOk(u, [c])
    expect(results[0]).toEqual({
      index: 0,
      changeId: c.changeId,
      status: 'rejected',
      error: 'incomplete_entity',
      issues: [
        { path: 'fields.urgency', message: 'Required to create a new entity' },
        { path: 'fields.importance', message: 'Required to create a new entity' },
      ],
    })
    expect(JSON.stringify(results)).not.toContain('secret-marker')
    expect(decodeCursor(cursor)).toBe(0)
    const exp = await getStore().exportAll(u)
    expect(exp.changes).toEqual([])
    expect(exp.entities).toEqual([])
    // Not stored as an idempotency record either: a complete re-send with the same id applies.
    const retry = await pushOk(u, [{ ...c, fields: taskFields }])
    expect(retry.results[0]).toMatchObject({ status: 'applied', seq: 1 })
  })

  it('history records overwritten values with increasing seq', async () => {
    const u = user()
    const id = randomUUID()
    await pushOk(u, [newTask({ entityId: id, fields: { ...taskFields, title: 'A' } })])
    await pushOk(u, [change({ entityId: id, fields: { title: 'B' } })])
    const exp = await getStore().exportAll(u)
    expect(exp.changes.map((h) => [h.seq, h.change.fields?.title])).toEqual([
      [1, 'A'],
      [2, 'B'],
    ])
    expect(exp.entities[0].data.title).toBe('B')
  })

  it('concurrent pushes get distinct, contiguous sequence numbers and no change is lost', async () => {
    const u = user()
    const id = randomUUID()
    await pushOk(u, [newTask({ entityId: id })]) // seq 1: a shared entity everyone edits
    const batches = Array.from({ length: 4 }, (_, b) =>
      Array.from({ length: 4 }, (_, i) =>
        i % 2 === 0 ? change({ entityId: id, deviceId: `dev-${b}`, fields: { details: `b${b}i${i}` } }) : newTask(),
      ),
    )
    // Timing-based contention: allow more attempts than production so CI load cannot flake it.
    const tolerant = createSyncStore({ doc: t.doc, tableName: t.tableName }, { maxAttempts: 50 })
    const outs = await Promise.all(batches.map((batch) => tolerant.pushChanges(u, batch)))
    const seqs = outs.flatMap((o) =>
      o.results.map((r) => {
        expect(r.status).toBe('applied')
        return r.status === 'applied' ? r.seq : NaN
      }),
    )
    expect(new Set(seqs).size).toBe(16)
    expect([...seqs].sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i + 2))
    const exp = await getStore().exportAll(u)
    expect(exp.changes.map((h) => h.seq)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1))
    expect(new Set(exp.changes.map((h) => h.change.changeId))).toEqual(
      new Set([...batches.flat().map((c) => c.changeId), exp.changes[0].change.changeId]),
    )
    expect(decodeCursor(exp.cursor)).toBe(17)
    // No lost update on the shared entity: the highest-clock edit wins.
    const edits = batches.flat().filter((c) => c.entityId === id) as Array<{ hlc: { wallMs: number }; fields: { details: string } }>
    const winner = edits.reduce((a, b) => (b.hlc.wallMs > a.hlc.wallMs ? b : a))
    expect(exp.entities.find((e) => e.entityId === id)?.data.details).toBe(winner.fields.details)
  })

  it('no lost update when a commit lands between the counter read and the entity read', async () => {
    const u = user()
    const id = randomUUID()
    await pushOk(u, [newTask({ entityId: id, fields: { ...taskFields, details: 'x' } })])

    // Store A's first counter read is held until B has committed. Whether A has already issued its
    // entity read at that point is observed (not timed): Promise.all would issue it in the same
    // synchronous step, the fixed code only after the counter read returns.
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let signalHeld!: () => void
    const held = new Promise<void>((r) => (signalHeld = r))
    let entIssued: Promise<unknown> | undefined
    let holding = true
    const doc = {
      send: ((cmd: unknown) => {
        const sk = cmd instanceof GetCommand ? String(cmd.input.Key?.SK) : ''
        if (holding && sk === 'META#seq') {
          holding = false
          signalHeld()
          return gate.then(() => t.doc.send(cmd as GetCommand))
        }
        const out = t.doc.send(cmd as GetCommand)
        if (sk.startsWith('ENT#') && entIssued === undefined) entIssued = out
        return out
      }) as typeof t.doc.send,
    }
    const a = createSyncStore({ doc, tableName: t.tableName })
    const pA = a.pushChanges(u, [change({ entityId: id, hlc: { wallMs: 3_000_000, counter: 0 }, fields: { title: 'A' } })])
    await held
    if (entIssued) await entIssued // old behaviour: A's entity snapshot is taken before B commits
    const rb = await pushOk(u, [change({ entityId: id, hlc: { wallMs: 2_000_000, counter: 0 }, fields: { details: 'B' } })])
    release()
    const ra = await pA
    expect(rb.results[0]).toMatchObject({ status: 'applied', seq: 2 })
    expect(ra.results[0]).toMatchObject({ status: 'applied', seq: 3 })
    const { entities } = await getStore().pullSince(u, undefined, 10)
    expect(entities[0].data).toMatchObject({ title: 'A', details: 'B' })
  })

  it('an SDK-level resend of a committed transaction is idempotent and reports applied', async () => {
    const u = user()
    const doc = {
      send: (async (cmd: unknown) => {
        if (cmd instanceof TransactWriteCommand) {
          expect(cmd.input.ClientRequestToken).toMatch(/^.{1,36}$/)
          await t.doc.send(cmd) // first delivery commits, but its response is "lost"
        }
        return t.doc.send(cmd as TransactWriteCommand) // the retry with the same input
      }) as typeof t.doc.send,
    }
    const c = newTask()
    const out = await createSyncStore({ doc, tableName: t.tableName }).pushChanges(u, [c])
    expect(out.results[0]).toMatchObject({ status: 'applied', seq: 1 })
    expect((await getStore().exportAll(u)).changes).toHaveLength(1)
  })

  it('duplicate race: concurrent pushes of the same changeId yield one applied and one duplicate', async () => {
    const u = user()
    const c = newTask()
    const outs = await Promise.all([getStore().pushChanges(u, [c]), getStore().pushChanges(u, [c])])
    const statuses = outs.map((o) => o.results[0].status).sort()
    expect(statuses).toEqual(['applied', 'duplicate'])
    expect(outs.map((o) => (o.results[0] as { seq: number }).seq)).toEqual([1, 1])
    const exp = await getStore().exportAll(u)
    expect(exp.changes).toHaveLength(1)
  })

  it('TransactionInProgressException is retried like a cancellation', async () => {
    const u = user()
    let thrown = false
    const flaky = {
      send: ((cmd: unknown) => {
        if (cmd instanceof TransactWriteCommand && !thrown) {
          thrown = true
          return Promise.reject(Object.assign(new Error('in progress'), { name: 'TransactionInProgressException' }))
        }
        return t.doc.send(cmd as TransactWriteCommand)
      }) as typeof t.doc.send,
    }
    const s = createSyncStore({ doc: flaky, tableName: t.tableName }, { sleep: () => Promise.resolve() })
    const out = await s.pushChanges(u, [newTask()])
    expect(thrown).toBe(true)
    expect(out.results[0]).toMatchObject({ status: 'applied', seq: 1 })
  })

  it('throws StoreBusyError carrying the results so far when the counter stays contended', async () => {
    const u = user()
    let transacts = 0
    const flaky = {
      send: ((cmd: unknown) => {
        if (cmd instanceof TransactWriteCommand && ++transacts > 1) {
          const err = Object.assign(new Error('cancelled'), {
            name: 'TransactionCanceledException',
            CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }, { Code: 'None' }, { Code: 'None' }],
          })
          return Promise.reject(err)
        }
        return t.doc.send(cmd as TransactWriteCommand)
      }) as typeof t.doc.send,
    }
    const sleeps: number[] = []
    const busyStore = createSyncStore(
      { doc: flaky, tableName: t.tableName },
      { sleep: (ms) => (sleeps.push(ms), Promise.resolve()) },
    )
    const first = newTask()
    const err = await busyStore.pushChanges(u, [first, 42, newTask(), newTask()]).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(StoreBusyError)
    const busy = err as StoreBusyError
    expect(busy.failedIndex).toBe(2)
    expect(busy.results.map((r) => r.status)).toEqual(['applied', 'rejected'])
    expect(transacts).toBe(6) // 1 success + 5 attempts for the third change
    expect(sleeps).toHaveLength(4)
    for (const ms of sleeps) expect(ms).toBeGreaterThanOrEqual(10)
    // The applied change stays applied; the rest was not stored.
    const exp = await getStore().exportAll(u)
    expect(exp.changes.map((h) => h.change.changeId)).toEqual([first.changeId])
  })
})

describe('pullSince', () => {
  const kinds = () => {
    const person = randomUUID()
    return [
      newTask(),
      change({ entityType: 'person', fields: { firstname: 'Ada', lastname: 'L' } }),
      change({
        entityType: 'initiative',
        fields: { title: 'I', ragStatus: 'green', priority: 'P1', needsAttention: false, driId: person },
      }),
      change({ entityType: 'program', fields: { title: 'P', ragStatus: 'amber', priority: 'P0' } }),
      change({
        entityType: 'activity',
        fields: { type: 'task_added', taskId: randomUUID(), taskTitle: 'T', timestamp: '2026-01-01T00:00:00Z' },
      }),
    ]
  }

  it('initial pull returns all entity types and the final page has hasMore false', async () => {
    const u = user()
    await pushOk(u, kinds())
    const pages = await pullAll(u, 500)
    expect(pages).toHaveLength(1)
    expect(pages[0].hasMore).toBe(false)
    expect(pages[0].entities.map((e) => e.entityType).sort()).toEqual(
      ['activity', 'initiative', 'person', 'program', 'task'],
    )
    expect(decodeCursor(pages[0].cursor)).toBe(5)
  })

  it('incremental pull returns only the changed entity, in its current state', async () => {
    const u = user()
    const id = randomUUID()
    await pushOk(u, [newTask({ entityId: id }), newTask(), newTask()])
    const first = await getStore().pullSince(u, undefined, 500)
    await pushOk(u, [change({ entityId: id, deviceId: 'dev-b', fields: { details: 'changed' } })])
    const second = await getStore().pullSince(u, first.cursor, 500)
    expect(second.entities).toHaveLength(1)
    expect(second.entities[0]).toMatchObject({ entityId: id, seq: 4, data: { ...taskFields, details: 'changed' } })
    expect(second.hasMore).toBe(false)
  })

  it('nothing changed: empty entities, same cursor, hasMore false (also for an empty account)', async () => {
    const u = user()
    await pushOk(u, [newTask()])
    const first = await getStore().pullSince(u, undefined, 500)
    const again = await getStore().pullSince(u, first.cursor, 500)
    expect(again).toEqual({ entities: [], cursor: first.cursor, hasMore: false })
    expect(await getStore().pullSince(user(), undefined, 500)).toEqual({
      entities: [],
      cursor: encodeCursor(0),
      hasMore: false,
    })
  })

  it('paging: 3 entities with limit 2 across pages, last page hasMore false', async () => {
    const u = user()
    await pushOk(u, [newTask(), newTask(), newTask()])
    const pages = await pullAll(u, 2)
    expect(pages.map((p) => [p.entities.length, p.hasMore])).toEqual([
      [2, true],
      [1, false],
    ])
    expect(new Set(pages.flatMap((p) => p.entities.map((e) => e.entityId))).size).toBe(3)
  })

  it('paging: an entity with changes across the page boundary is neither duplicated nor lost', async () => {
    const u = user()
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()]
    // seq: 1=A 2=B 3=A 4=C 5=A 6=B
    await pushOk(u, [
      newTask({ entityId: a }),
      newTask({ entityId: b }),
      change({ entityId: a, fields: { details: 'a2' } }),
      newTask({ entityId: c }),
      change({ entityId: a, fields: { details: 'a3' } }),
      change({ entityId: b, fields: { details: 'b2' } }),
    ])
    const p1 = await getStore().pullSince(u, undefined, 2)
    expect(p1.entities.map((e) => e.entityId)).toEqual([a, b])
    expect(p1.hasMore).toBe(true)
    expect(decodeCursor(p1.cursor)).toBe(3) // stops right before seq 4 (C), the 3rd distinct entity
    expect(p1.entities[0]).toMatchObject({ seq: 5, data: { details: 'a3' } }) // current state, newer than cursor
    const p2 = await getStore().pullSince(u, p1.cursor, 2)
    expect(p2.entities.map((e) => e.entityId)).toEqual([c, a])
    expect(decodeCursor(p2.cursor)).toBe(5)
    expect(p2.hasMore).toBe(true)
    const p3 = await getStore().pullSince(u, p2.cursor, 2)
    expect(p3.entities.map((e) => e.entityId)).toEqual([b])
    expect(p3).toMatchObject({ hasMore: false })
    expect(decodeCursor(p3.cursor)).toBe(6)
    // Within one page, repeated changes for one entity yield it once.
    const all = await getStore().pullSince(u, undefined, 500)
    expect(all.entities.map((e) => e.entityId)).toEqual([a, b, c])
  })

  it('pages through more than one BatchGet chunk (limit > 100) without loss', async () => {
    const u = user()
    for (let i = 0; i < 3; i++) await pushOk(u, Array.from({ length: 50 }, () => newTask()))
    const pages = await pullAll(u, 120)
    expect(pages.map((p) => p.entities.length)).toEqual([120, 30])
    expect(new Set(pages.flatMap((p) => p.entities.map((e) => e.entityId))).size).toBe(150)
  })
})

describe('exportAll', () => {
  it('contains every entity (incl. the deleted one) and every change in seq order', async () => {
    const u = user()
    const del = randomUUID()
    await pushOk(u, [
      newTask({ entityId: del, fields: { ...taskFields, details: 'D' } }),
      newTask(),
      change({ entityType: 'person', fields: { firstname: 'A', lastname: 'B' } }),
    ])
    await pushOk(u, [change({ entityId: del, op: 'delete' })])
    const exp = await getStore().exportAll(u)
    expect(ExportSchema.safeParse(exp).success).toBe(true)
    expect(exp.formatVersion).toBe(1)
    expect(exp.entities).toHaveLength(3)
    expect(exp.entities.find((e) => e.entityId === del)).toMatchObject({
      deleted: true,
      data: { title: 'T', details: 'D' },
    })
    expect(exp.entities.filter((e) => e.deleted)).toHaveLength(1)
    expect(exp.changes.map((h) => h.seq)).toEqual([1, 2, 3, 4])
    expect(exp.changes[3].change.op).toBe('delete')
    for (const h of exp.changes) expect(Number.isNaN(Date.parse(h.receivedAt))).toBe(false)
    expect(decodeCursor(exp.cursor)).toBe(4)
  })

  it('exports stored history that the current ChangeSchema would reject, but fails on broken items', async () => {
    const u = user()
    const legacy: Over = { ...newTask(), fields: { ...taskFields, legacyField: 'kept' } }
    const putChg = (seq: number, change: string) =>
      t.doc.send(
        new PutCommand({
          TableName: t.tableName,
          Item: {
            PK: `USER#${u}`,
            SK: `CHG#${String(seq).padStart(12, '0')}`,
            seq,
            receivedAt: '2026-01-01T00:00:00.000Z',
            entityType: 'task',
            entityId: legacy.entityId,
            changeId: legacy.changeId,
            change,
          },
        }),
      )
    await putChg(1, JSON.stringify(legacy))
    const exp = await getStore().exportAll(u)
    expect(exp.changes).toHaveLength(1)
    expect(exp.changes[0].change.fields).toMatchObject({ legacyField: 'kept' })

    const { changeId: _drop, ...broken } = legacy
    void _drop
    await putChg(2, JSON.stringify(broken))
    await expect(getStore().exportAll(u)).rejects.toBeInstanceOf(StoreCorruptionError)
  })

  it('export of an empty account has empty lists and the cursor for 0', async () => {
    const exp = await getStore().exportAll(user())
    expect(ExportSchema.safeParse(exp).success).toBe(true)
    expect(exp).toMatchObject({ formatVersion: 1, entities: [], changes: [], cursor: encodeCursor(0) })
  })

  it('stores deeply nested metadata and extreme numbers that native DynamoDB maps would reject', async () => {
    const u = user()
    let deep: Record<string, unknown> = { leaf: 1e200 }
    for (let i = 0; i < 40; i++) deep = { n: deep }
    const { results } = await pushOk(u, [newTask({ fields: { ...taskFields, metadata: deep } })])
    expect(results[0].status).toBe('applied')
    const exp = await getStore().exportAll(u)
    expect(exp.entities[0].data.metadata).toEqual(deep)
  })
})

describe('per-user partitioning', () => {
  it("other user's data is invisible to pull and export", async () => {
    const [a, b] = [user(), user()]
    await pushOk(a, [newTask()])
    expect((await getStore().pullSince(b, undefined, 500)).entities).toEqual([])
    const exp = await getStore().exportAll(b)
    expect(exp.entities).toEqual([])
    expect(exp.changes).toEqual([])
  })

  it('same entity id for two users: each only touches its own entity', async () => {
    const [a, b] = [user(), user()]
    const id = randomUUID()
    await pushOk(a, [newTask({ entityId: id, fields: { ...taskFields, title: 'A' } })])
    const before = await getStore().pullSince(a, undefined, 500)
    const r = await pushOk(b, [newTask({ entityId: id, fields: { ...taskFields, title: 'B' } })])
    expect(r.results[0]).toMatchObject({ status: 'applied', seq: 1 })
    expect(await getStore().pullSince(a, undefined, 500)).toEqual(before)
    expect((await getStore().pullSince(b, undefined, 500)).entities[0].data.title).toBe('B')
  })

  it('same change id for two users: both applied', async () => {
    const [a, b] = [user(), user()]
    const c = newTask()
    const ra = await pushOk(a, [c])
    const rb = await pushOk(b, [c])
    expect(ra.results[0]).toMatchObject({ status: 'applied', seq: 1 })
    expect(rb.results[0]).toMatchObject({ status: 'applied', seq: 1 })
  })
})

describe('links are stored as pushed', () => {
  it('link to a deleted initiative is kept; the initiative is returned as a tombstone', async () => {
    const u = user()
    const [x, prog] = [randomUUID(), randomUUID()]
    await pushOk(u, [
      change({ entityType: 'initiative', entityId: x, fields: { title: 'X', ragStatus: 'red', priority: 'P2', needsAttention: true } }),
      change({
        entityType: 'program',
        entityId: prog,
        fields: { title: 'P', ragStatus: 'green', priority: 'P1' },
        links: { initiativeIds: { add: [x] } },
      }),
      change({ entityType: 'initiative', entityId: x, op: 'delete' }),
    ])
    const { entities } = await getStore().pullSince(u, undefined, 500)
    expect(entities.find((e) => e.entityId === prog)?.data.initiativeIds).toEqual([x])
    expect(entities.find((e) => e.entityId === x)).toMatchObject({ entityType: 'initiative', deleted: true })
  })

  it('link to an unknown id is accepted', async () => {
    const u = user()
    const unknown = randomUUID()
    const { results } = await pushOk(u, [newTask({ links: { linkedProgramIds: { add: [unknown] } } })])
    expect(results[0].status).toBe('applied')
    const { entities } = await getStore().pullSince(u, undefined, 500)
    expect(entities[0].data.linkedProgramIds).toEqual([unknown])
  })
})
