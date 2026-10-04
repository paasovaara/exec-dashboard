import { createHash, randomUUID } from 'node:crypto'
import type { Change, ExportData, Snapshot } from '@exec-dashboard/shared'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import type { Authenticator } from '../auth/authenticator.ts'
import { createLogger } from '../logger.ts'
import { dumpToChanges, expectedSnapshots, generateRealisticDump, snapshotKey, type ExpectedSnapshots } from '../test/realistic-data.ts'
import { useTestTable } from '../test/table.ts'

// Round trip of the deterministic realistic data set (task 5.1) through the HTTP API against
// DynamoDB Local. realistic-data.ts uses the change array index as its seq stand-in, so the
// changes are pushed in array order, one batch after another (never concurrently).

const t = useTestTable()

// Same header-to-user authenticator as routes.test.ts (the import guard keeps auth/dev.ts out of tests).
const devAuthenticator: Authenticator = {
  authenticate: (h) => {
    const m = /^Bearer dev:([A-Za-z0-9_-]{1,64})$/.exec(h ?? '')
    return m ? { userId: m[1] } : null
  },
}

const app = createApp({
  db: t,
  tableName: t.tableName,
  logger: createLogger({ version: '9.9.9', sink: () => {} }),
  version: '9.9.9',
  authenticator: devAuthenticator,
})
const as = (user: string) => ({ authorization: `Bearer dev:${user}` })
const get = async <T>(user: string, path: string): Promise<T> => {
  const res = await app.request(path, { headers: as(user) })
  expect(res.status).toBe(200)
  return (await res.json()) as T
}
interface PushResult {
  results: Array<{ status: string }>
  cursor: string
}
const push = async (user: string, changes: Change[]): Promise<PushResult> => {
  const res = await app.request('/sync/push', {
    method: 'POST',
    headers: { ...as(user), 'content-type': 'application/json' },
    body: JSON.stringify({ changes }),
  })
  expect(res.status).toBe(200)
  return (await res.json()) as PushResult
}
/** Sequential batches of 100; returns the status of every change in order. */
async function pushAll(user: string, changes: Change[]): Promise<string[]> {
  const statuses: string[] = []
  for (let i = 0; i < changes.length; i += 100) {
    const body = await push(user, changes.slice(i, i + 100))
    statuses.push(...body.results.map((r) => r.status))
  }
  return statuses
}
/**
 * Follows the cursor to the end. Pull pages are by change sequence, so an entity edited again
 * after an earlier page can come back on a later page; every copy is read after the last push,
 * so all copies must be identical. Returns one snapshot per entity, in first-seen order, and the
 * number of repeated copies.
 */
async function pullAll(user: string): Promise<{ snapshots: Snapshot[]; repeats: number }> {
  const byKey = new Map<string, Snapshot>()
  let repeats = 0
  let since: string | undefined
  for (;;) {
    const q = new URLSearchParams({ limit: '500' })
    if (since) q.set('since', since)
    const body = await get<{ entities: Snapshot[]; cursor: string; hasMore: boolean }>(user, `/sync/pull?${q.toString()}`)
    for (const e of body.entities) {
      const key = snapshotKey(e.entityType, e.entityId)
      const seen = byKey.get(key)
      if (seen) {
        expect(e, `repeated copy of ${key}`).toEqual(seen)
        repeats++
      } else byKey.set(key, e)
    }
    if (!body.hasMore) return { snapshots: [...byKey.values()], repeats }
    since = body.cursor
  }
}

const LINK_LISTS = new Set(['linkedInitiativeIds', 'linkedProgramIds', 'initiativeIds'])
/** Canonical JSON: keys sorted recursively, link arrays sorted. */
function canonical(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const items = value.map((v) => canonical(v))
    return key !== undefined && LINK_LISTS.has(key) ? items.sort() : items
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v, k)]),
    )
  }
  return value
}
const checksum = (deleted: boolean, data: Record<string, unknown>): string =>
  createHash('sha256').update(JSON.stringify(canonical({ data, deleted }))).digest('hex')

const dump = generateRealisticDump(42)
const changes = dumpToChanges(dump, { seed: 42 })
const expected: ExpectedSnapshots = expectedSnapshots(dump, changes)

describe('realistic data round trip', () => {
  const alice = `u-${randomUUID()}`
  const bob = `u-${randomUUID()}`
  let pushStatuses: string[] = []
  let pulled: Snapshot[] = []
  let pullRepeats = 0
  let exp1: ExportData
  let rePushStatuses: string[] = []
  let exp2: ExportData
  let durationMs = 0

  beforeAll(async () => {
    const start = performance.now()
    pushStatuses = await pushAll(alice, changes)
    ;({ snapshots: pulled, repeats: pullRepeats } = await pullAll(alice))
    exp1 = await get<ExportData>(alice, '/export')
    rePushStatuses = await pushAll(alice, changes)
    exp2 = await get<ExportData>(alice, '/export')
    durationMs = performance.now() - start
    console.info(`realistic round trip: ${changes.length} changes pushed twice, ${pulled.length} entities (${pullRepeats} repeated copies across pull pages), ${(durationMs / 1000).toFixed(1)} s`)
  }, 120_000)

  it('applies every pushed change', () => {
    expect(changes.length).toBeGreaterThan(4000)
    expect(pushStatuses).toHaveLength(changes.length)
    expect(pushStatuses.filter((s) => s !== 'applied')).toEqual([])
  })

  it('pulls one snapshot per generated entity with matching counts per type', () => {
    expect(pulled).toHaveLength(expected.size)
    expect(new Set(pulled.map((s) => snapshotKey(s.entityType, s.entityId))).size).toBe(pulled.length)
    const count = (type: string): number => pulled.filter((s) => s.entityType === type).length
    expect(count('person')).toBe(dump.persons.length)
    expect(count('initiative')).toBe(dump.initiatives.length)
    expect(count('program')).toBe(dump.programs.length)
    expect(count('task')).toBe(dump.tasks.length)
    expect(count('activity')).toBe(dump.activity.length)
  })

  it('matches expectedSnapshots field by field (values, nulls, link sets, deleted flags)', () => {
    for (const s of pulled) {
      const key = snapshotKey(s.entityType, s.entityId)
      const want = expected.get(key)
      expect(want, key).toBeDefined()
      expect(s.deleted, `${key} deleted`).toBe(want!.deleted)
      expect(new Set(Object.keys(s.data)), `${key} field names`).toEqual(new Set(Object.keys(want!.data)))
      for (const [field, value] of Object.entries(want!.data)) {
        const actual = s.data[field]
        if (LINK_LISTS.has(field)) expect([...(actual as string[])].sort(), `${key}.${field}`).toEqual([...(value as string[])].sort())
        else expect(actual, `${key}.${field}`).toEqual(value)
      }
    }
  })

  it('exports entities equal to the pulled snapshots, one change per push in seq order, with matching checksums', () => {
    expect(exp1.formatVersion).toBe(1)
    const byKey = (a: Snapshot, b: Snapshot): number => (snapshotKey(a.entityType, a.entityId) < snapshotKey(b.entityType, b.entityId) ? -1 : 1)
    expect([...exp1.entities].sort(byKey)).toEqual([...pulled].sort(byKey))
    expect(exp1.changes).toHaveLength(changes.length)
    for (let i = 1; i < exp1.changes.length; i++) expect(exp1.changes[i].seq).toBeGreaterThan(exp1.changes[i - 1].seq)
    expect(exp1.changes.map((c) => c.change.changeId)).toEqual(changes.map((c) => c.changeId))

    expect(exp1.entities).toHaveLength(expected.size)
    for (const s of exp1.entities) {
      const want = expected.get(snapshotKey(s.entityType, s.entityId))!
      expect(checksum(s.deleted, s.data), snapshotKey(s.entityType, s.entityId)).toBe(checksum(want.deleted, want.data))
    }
  })

  it('re-pushing the whole data set is all duplicates and the export is unchanged', () => {
    expect(rePushStatuses).toHaveLength(changes.length)
    expect(rePushStatuses.filter((s) => s !== 'duplicate')).toEqual([])
    expect({ ...exp2, exportedAt: '' }).toEqual({ ...exp1, exportedAt: '' })
  })

  it('a second user sees no entities', async () => {
    expect((await pullAll(bob)).snapshots).toEqual([])
    const exp = await get<ExportData>(bob, '/export')
    expect(exp.entities).toEqual([])
    expect(exp.changes).toEqual([])
  })
})
