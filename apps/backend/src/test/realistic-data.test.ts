import { ChangeSchema, LocalStoreDumpSchema } from '@exec-dashboard/shared'
import { describe, expect, it } from 'vitest'
import { dumpToChanges, expectedSnapshots, generateRealisticDump, snapshotKey } from './realistic-data.ts'

const dump = generateRealisticDump(42)
const changes = dumpToChanges(dump, { seed: 42 })
const REF = '2026-10-04'

describe('generateRealisticDump', () => {
  it('passes LocalStoreDumpSchema and has roughly the specified volume', () => {
    expect(LocalStoreDumpSchema.safeParse(dump).success).toBe(true)
    expect(dump.persons).toHaveLength(30)
    expect(dump.initiatives).toHaveLength(60)
    expect(dump.programs).toHaveLength(12)
    expect(dump.tasks).toHaveLength(1500)
    const finished = dump.tasks.filter((t) => t.status !== 'active').length
    expect(dump.activity).toHaveLength(1500 + finished)
  })

  it('is deterministic per seed and differs between seeds', () => {
    expect(generateRealisticDump(42)).toEqual(dump)
    expect(dumpToChanges(dump, { seed: 42 })).toEqual(changes)
    expect(generateRealisticDump(43)).not.toEqual(dump)
  })

  it('has unique ids', () => {
    const ids = [...dump.persons, ...dump.initiatives, ...dump.programs, ...dump.tasks, ...dump.activity].map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('covers every model and enum value', () => {
    for (const rag of ['red', 'amber', 'green']) {
      expect(dump.initiatives.some((i) => i.ragStatus === rag)).toBe(true)
      expect(dump.programs.some((p) => p.ragStatus === rag)).toBe(true)
    }
    for (const priority of ['P0', 'P1', 'P2']) {
      expect(dump.initiatives.some((i) => i.priority === priority)).toBe(true)
      expect(dump.programs.some((p) => p.priority === priority)).toBe(true)
    }
    expect(dump.initiatives.some((i) => i.needsAttention)).toBe(true)
    expect(dump.initiatives.some((i) => !i.needsAttention)).toBe(true)
    expect(dump.initiatives.some((i) => typeof i.targetDate === 'string')).toBe(true)
    expect(dump.initiatives.some((i) => !i.targetDate)).toBe(true)
    expect(dump.initiatives.some((i) => typeof i.driId === 'string')).toBe(true)
    expect(dump.initiatives.some((i) => !i.driId)).toBe(true)

    expect(dump.persons.some((p) => typeof p.title === 'string')).toBe(true)
    expect(dump.persons.some((p) => p.title == null)).toBe(true)
    expect(dump.persons.some((p) => typeof p.avatar === 'string')).toBe(true)
    expect(dump.persons.some((p) => p.avatar == null)).toBe(true)

    const quadrants = new Set(dump.tasks.map((t) => `${t.urgency}/${t.importance}`))
    expect(quadrants.size).toBe(4)
    for (const status of ['active', 'done', 'deleted']) expect(dump.tasks.some((t) => t.status === status)).toBe(true)
    expect(dump.tasks.some((t) => t.details === undefined)).toBe(true)
    expect(dump.tasks.some((t) => t.details?.includes('\n'))).toBe(true)
    expect(dump.tasks.some((t) => t.details && /[^\p{ASCII}]/u.test(t.details))).toBe(true)
    const day = (t: { dueDate?: string | null }): string | undefined => t.dueDate?.slice(0, 10)
    expect(dump.tasks.some((t) => day(t) !== undefined && day(t)! < REF)).toBe(true)
    expect(dump.tasks.some((t) => day(t) === REF)).toBe(true)
    expect(dump.tasks.some((t) => day(t) !== undefined && day(t)! > REF)).toBe(true)
    expect(dump.tasks.some((t) => t.dueDate === null)).toBe(true)
    expect(dump.tasks.some((t) => t.metadata !== undefined)).toBe(true)
    expect(dump.tasks.some((t) => t.metadata === undefined)).toBe(true)
    for (let n = 0; n <= 3; n++) {
      expect(dump.tasks.some((t) => t.linkedInitiativeIds?.length === n)).toBe(true)
      expect(dump.tasks.some((t) => t.linkedProgramIds?.length === n)).toBe(true)
    }

    const counts = dump.programs.map((p) => p.initiativeIds.length)
    expect(Math.min(...counts)).toBe(0)
    expect(Math.max(...counts)).toBe(10)
    const membership = new Map<string, number>()
    for (const p of dump.programs) for (const id of p.initiativeIds) membership.set(id, (membership.get(id) ?? 0) + 1)
    expect(dump.initiatives.some((i) => !membership.has(i.id))).toBe(true)
    expect([...membership.values()].some((c) => c > 1)).toBe(true)

    for (const type of ['task_added', 'task_done', 'task_deleted']) expect(dump.activity.some((a) => a.type === type)).toBe(true)
  })

  it('references only generated ids and keeps activity consistent with tasks', () => {
    const persons = new Set(dump.persons.map((p) => p.id))
    const initiatives = new Set(dump.initiatives.map((i) => i.id))
    const programs = new Set(dump.programs.map((p) => p.id))
    const tasks = new Map(dump.tasks.map((t) => [t.id, t]))
    for (const i of dump.initiatives) if (i.driId) expect(persons.has(i.driId)).toBe(true)
    for (const p of dump.programs) for (const id of p.initiativeIds) expect(initiatives.has(id)).toBe(true)
    for (const t of dump.tasks) {
      for (const id of t.linkedInitiativeIds ?? []) expect(initiatives.has(id)).toBe(true)
      for (const id of t.linkedProgramIds ?? []) expect(programs.has(id)).toBe(true)
      expect(dump.activity.filter((a) => a.taskId === t.id && a.type === 'task_added')).toHaveLength(1)
    }
    for (const t of dump.tasks) {
      const types = dump.activity.filter((a) => a.taskId === t.id).map((a) => a.type)
      expect(types.includes('task_done')).toBe(t.status === 'done')
      expect(types.includes('task_deleted')).toBe(t.status === 'deleted')
    }
    for (const a of dump.activity) {
      const task = tasks.get(a.taskId)
      expect(task).toBeDefined()
      expect(a.taskTitle).toBe(task!.title)
      if (a.type === 'task_added') {
        expect(Object.keys(a.metadata!).every((k) => ['urgency', 'importance', 'dueDate', 'linkedInitiativeIds', 'linkedProgramIds'].includes(k))).toBe(true)
      }
    }
  })
})

describe('dumpToChanges', () => {
  it('produces only valid wire changes with unique change ids', () => {
    for (const c of changes) expect(ChangeSchema.safeParse(c).success).toBe(true)
    expect(new Set(changes.map((c) => c.changeId)).size).toBe(changes.length)
  })

  it('creates every entity and adds an edit history from two devices incl. deletes and links', () => {
    const creates = dump.persons.length + dump.initiatives.length + dump.programs.length + dump.tasks.length + dump.activity.length
    expect(changes.length).toBeGreaterThan(creates + 300)
    expect(new Set(changes.map((c) => c.deviceId)).size).toBe(2)
    for (const type of ['task', 'person', 'initiative', 'program']) {
      expect(changes.some((c) => c.entityType === type && c.op === 'delete')).toBe(true)
    }
    expect(changes.some((c) => c.op === 'upsert' && c.entityType === 'task' && (c.links as { linkedInitiativeIds?: { remove?: string[] } } | undefined)?.linkedInitiativeIds?.remove)).toBe(true)
  })
})

describe('expectedSnapshots', () => {
  const expected = expectedSnapshots(dump, changes)

  it('has one snapshot per entity', () => {
    const total = dump.persons.length + dump.initiatives.length + dump.programs.length + dump.tasks.length + dump.activity.length
    expect(expected.size).toBe(total)
  })

  it('reflects deletes, edits and link changes', () => {
    const deletedByType = (type: string): number => [...expected].filter(([k, v]) => k.startsWith(`${type}:`) && v.deleted).length
    expect(deletedByType('task')).toBeGreaterThanOrEqual(40)
    expect(deletedByType('person')).toBe(3)
    expect(deletedByType('initiative')).toBe(4)
    expect(deletedByType('program')).toBe(1)

    // Every entity carries the required keys and the link lists of tasks/programs are arrays.
    for (const t of dump.tasks) {
      const e = expected.get(snapshotKey('task', t.id))!
      expect(e.data.title).toEqual(expect.any(String))
      expect(Array.isArray(e.data.linkedInitiativeIds)).toBe(true)
      expect(Array.isArray(e.data.linkedProgramIds)).toBe(true)
    }
    // The history changes something compared with the plain dump.
    expect(dump.tasks.some((t) => expected.get(snapshotKey('task', t.id))!.data.title !== t.title)).toBe(true)
    expect(dump.tasks.some((t) => (expected.get(snapshotKey('task', t.id))!.data.linkedInitiativeIds as string[]).length !== (t.linkedInitiativeIds ?? []).length)).toBe(true)
  })

  it('applies the documented tie-break for concurrent edits', () => {
    const a = { changeId: '11111111-1111-4111-8111-111111111111', deviceId: 'device-a', hlc: { wallMs: 5, counter: 0 }, entityType: 'person', entityId: dump.persons[0].id, op: 'upsert', fields: { lastname: 'FromA' } }
    const b = { ...a, changeId: '22222222-2222-4222-8222-222222222222', deviceId: 'device-b', fields: { lastname: 'FromB' } }
    const lastname = (list: unknown[]): unknown =>
      expectedSnapshots(dump, ChangeSchema.array().parse(list)).get(snapshotKey('person', dump.persons[0].id))!.data.lastname
    expect(lastname([a, b])).toBe('FromB')
    expect(lastname([b, a])).toBe('FromB')
    expect(lastname([a, { ...b, hlc: { wallMs: 5, counter: 0 }, fields: { lastname: 'FromB' } }, { ...a, changeId: '33333333-3333-4333-8333-333333333333', hlc: { wallMs: 5, counter: 1 }, fields: { lastname: 'A-counter' } }])).toBe('A-counter')
  })

  it('keeps expected initiative driIds pointing at generated persons', () => {
    const persons = new Set(dump.persons.map((p) => p.id))
    let checked = 0
    for (const i of dump.initiatives) {
      const driId = expected.get(snapshotKey('initiative', i.id))!.data.driId
      if (driId === null || driId === undefined) continue
      expect(persons.has(driId as string)).toBe(true)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('lets remove win when one change adds and removes the same link id', () => {
    const p = dump.programs[0]
    const change = ChangeSchema.parse({
      changeId: '44444444-4444-4444-8444-444444444444',
      deviceId: 'device-a',
      hlc: { wallMs: 1, counter: 0 },
      entityType: 'program',
      entityId: p.id,
      op: 'upsert',
      links: { initiativeIds: { add: [dump.initiatives[0].id], remove: [dump.initiatives[0].id] } },
    })
    expect(expectedSnapshots(dump, [change]).get(snapshotKey('program', p.id))!.data.initiativeIds).toEqual([])
  })
})
