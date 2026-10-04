/**
 * Deterministic, made-up "realistic" data set for the sync API tests (all names, titles and URLs
 * are invented; nothing here is real data).
 *
 *  - `generateRealisticDump(seed)`   a LocalStoreDump of every model, passing LocalStoreDumpSchema.
 *  - `dumpToChanges(dump, options)`  the dump as ordered wire changes: one create per entity,
 *                                    then an edit history from two devices (see below).
 *  - `expectedSnapshots(dump, ...)`  the state each entity must end up in, derived with a small
 *                                    standalone implementation of the merge rules (it does NOT
 *                                    call applyChange or any other shared merge code).
 *
 * Merge rules used for the expectation (design: per-field last-writer-wins):
 *  - Every field is decided by the change with the greatest clock, compared as the tuple
 *    (wallMs, counter, deviceId, position), where deviceId compares as a plain string
 *    ('device-b' beats 'device-a') and position is the index in the pushed change list
 *    (the server's seq is assigned in push order). A null value is a value (it clears).
 *  - Every link id is decided on its own by the newest add/remove touching it (an id both added
 *    and removed by one change is removed).
 *  - A delete is a tombstone that wins forever; fields and links keep merging under it.
 *
 * The change list deliberately contains these conflict cases:
 *  - edits with strictly increasing clocks (the last edit of a field wins);
 *  - concurrent edits of one field with the same wallMs and counter from both devices
 *    (tie broken by deviceId) and with the same wallMs but different counters;
 *  - stale edits whose clocks are older than the entity's create (they lose);
 *  - a link removed and re-added later (present), and a link removed and then hit by a late-arriving
 *    older add (stays absent);
 *  - edits to already deleted entities (fields still update) and a delete with an old clock
 *    (still deleted).
 */
import { ChangeSchema, type Change, type LocalStoreDump } from '@exec-dashboard/shared'

export type { LocalStoreDump }

export interface RealisticDumpOptions {
  /** Reference "today" (YYYY-MM-DD) that due dates and timestamps are relative to. */
  referenceDate?: string
  persons?: number
  initiatives?: number
  programs?: number
  tasks?: number
}

export interface ChangeOptions {
  /** Seeds change ids and the edit history. */
  seed?: number
  /** Same reference date as the dump (edit clocks start there). */
  referenceDate?: string
  deviceIds?: readonly [string, string]
}

export interface ExpectedSnapshot {
  deleted: boolean
  data: Record<string, unknown>
}
export type ExpectedSnapshots = Map<string, ExpectedSnapshot>

export const DEFAULT_REFERENCE_DATE = '2026-10-04'
const DAY_MS = 86_400_000

export const snapshotKey = (entityType: string, entityId: string): string => `${entityType}:${entityId}`

// ---------------------------------------------------------------------------------------------
// Seeded PRNG (mulberry32) and helpers
// ---------------------------------------------------------------------------------------------

type Rng = () => number

function makeRng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const int = (rng: Rng, min: number, max: number): number => min + Math.floor(rng() * (max - min + 1))
const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)]
const chance = (rng: Rng, p: number): boolean => rng() < p
/** The first `values.length` indexes walk through all values (guarantees coverage), then random. */
const cover = <T>(rng: Rng, i: number, values: readonly T[]): T => (i < values.length ? values[i] : pick(rng, values))

function uuid(rng: Rng): string {
  const hex = (n: number): string => Array.from({ length: n }, () => int(rng, 0, 15).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(rng, ['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`
}

/** Distinct random picks, `count` clamped to the pool size. */
function sample<T>(rng: Rng, pool: readonly T[], count: number): T[] {
  const copy = [...pool]
  const out: T[] = []
  while (out.length < count && copy.length > 0) out.push(...copy.splice(int(rng, 0, copy.length - 1), 1))
  return out
}

// ---------------------------------------------------------------------------------------------
// Made-up content
// ---------------------------------------------------------------------------------------------

const FIRST_NAMES = ['Aino', 'Bruno', 'Chiara', 'Dmitri', 'Elena', 'Farid', 'Greta', 'Hugo', 'Ines', 'Jonas', 'Kaito', 'Lena', 'Mateo', 'Nora', 'Otto', 'Priya', 'Quentin', 'Rosa', 'Sven', 'Tuuli']
const LAST_NAMES = ['Almeida', 'Berg', 'Castillo', "D'Souza", 'Eriksen', 'Fontaine', 'Grünwald', 'Haddad', 'Ivanov', 'Jokinen', 'Kowalski', 'Lindqvist', 'Moreau', 'Nakamura', 'Okafor', 'Petrov', 'Quist', 'Rinne', 'Sato', 'Tanaka']
const JOB_TITLES = ['VP Engineering', 'Director of Product', 'Head of Design', 'Chief of Staff', 'Senior Program Manager', 'Engineering Manager', 'Data Lead', 'Operations Lead']
const TASK_VERBS = ['Review', 'Draft', 'Prepare', 'Schedule', 'Follow up on', 'Approve', 'Escalate', 'Summarize', 'Plan', 'Audit']
const TASK_NOUNS = ['quarterly roadmap', 'vendor contract', 'hiring plan', 'budget forecast', 'incident report', 'launch checklist', 'customer feedback', 'security review', 'team offsite', 'board update', 'migration plan', 'KPI dashboard']
const DETAILS = [
  'Short note about the next step.',
  'Agenda:\n- status\n- risks\n- decisions needed\n\nOwner to confirm before Friday.',
  'Café meeting with the Zürich team – bring the 日本語 summary, naïve estimates and a ☕ budget.',
  'Line one\nLine two\nLine three with trailing space ',
  'Quotes "double" and \'single\', a backslash \\ and a tab\there.',
]
const INITIATIVE_NOUNS = ['Platform reliability', 'Onboarding revamp', 'Cost optimization', 'Data quality', 'Mobile performance', 'Partner integrations', 'Accessibility upgrade', 'Search relevance', 'Billing cleanup', 'Observability rollout']
const PROGRAM_NAMES = ['Growth', 'Reliability', 'Efficiency', 'Customer Trust', 'Platform Foundations', 'International Expansion', 'People & Culture', 'Data Strategy', 'Security Posture', 'Product Quality', 'Partnerships', 'Developer Experience']

const RAG = ['red', 'amber', 'green'] as const
const PRIORITY = ['P0', 'P1', 'P2'] as const
const STATUS = ['active', 'done', 'deleted'] as const
const DATE_KINDS = ['past', 'today', 'future', 'none'] as const

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

// ---------------------------------------------------------------------------------------------
// Dump generator
// ---------------------------------------------------------------------------------------------

export function generateRealisticDump(seed: number, options: RealisticDumpOptions = {}): LocalStoreDump {
  const rng = makeRng(seed)
  const refMs = Date.parse(`${options.referenceDate ?? DEFAULT_REFERENCE_DATE}T12:00:00.000Z`)
  const nPersons = options.persons ?? 30
  const nInitiatives = options.initiatives ?? 60
  const nPrograms = options.programs ?? 12
  const nTasks = options.tasks ?? 1500

  const persons: LocalStoreDump['persons'] = []
  for (let i = 0; i < nPersons; i++) {
    // title/avatar: a value, an explicit null, or absent (cycled so all three always occur).
    const titleState = i % 3
    const avatarState = (i + int(rng, 0, 1)) % 3
    const person: LocalStoreDump['persons'][number] = {
      id: uuid(rng),
      firstname: pick(rng, FIRST_NAMES),
      lastname: pick(rng, LAST_NAMES),
    }
    if (titleState === 0) person.title = pick(rng, JOB_TITLES)
    else if (titleState === 1) person.title = null
    if (avatarState === 0) person.avatar = `https://avatars.example.com/u/${i + 1}.png`
    else if (avatarState === 1) person.avatar = null
    persons.push(person)
  }

  const initiatives: LocalStoreDump['initiatives'] = []
  for (let i = 0; i < nInitiatives; i++) {
    const initiative: LocalStoreDump['initiatives'][number] = {
      id: uuid(rng),
      ragStatus: RAG[i % 3],
      title: `${pick(rng, INITIATIVE_NOUNS)} ${i + 1}`,
      priority: PRIORITY[Math.floor(i / 3) % 3],
      needsAttention: i % 2 === 0 ? chance(rng, 0.5) : i % 4 === 1,
    }
    if (i < 2) initiative.needsAttention = i === 0
    if (chance(rng, 0.7)) initiative.targetDate = isoDay(refMs + int(rng, -30, 365) * DAY_MS)
    else if (chance(rng, 0.5)) initiative.targetDate = null
    if (chance(rng, 0.75)) initiative.driId = pick(rng, persons).id
    else if (chance(rng, 0.5)) initiative.driId = null
    initiatives.push(initiative)
  }
  // Make sure both with and without targetDate/driId exist even for tiny option sizes.
  if (initiatives.length > 1) {
    initiatives[0].targetDate = isoDay(refMs + 30 * DAY_MS)
    initiatives[0].driId = persons[0]?.id ?? null
    delete initiatives[1].targetDate
    delete initiatives[1].driId
  }

  const programs: LocalStoreDump['programs'] = []
  for (let i = 0; i < nPrograms; i++) {
    // i = 0 links nothing, i = 1 links up to 10; the rest 0-10 at random.
    const count = i === 0 ? 0 : i === 1 ? 10 : int(rng, 0, 10)
    const program: LocalStoreDump['programs'][number] = {
      id: uuid(rng),
      ragStatus: RAG[i % 3],
      title: `${PROGRAM_NAMES[i % PROGRAM_NAMES.length]}${i >= PROGRAM_NAMES.length ? ` ${i}` : ''}`,
      priority: PRIORITY[(i + Math.floor(i / 3)) % 3],
      initiativeIds: sample(rng, initiatives, count).map((x) => x.id),
    }
    if (chance(rng, 0.6)) program.targetDate = isoDay(refMs + int(rng, 0, 400) * DAY_MS)
    else if (chance(rng, 0.5)) program.targetDate = null
    programs.push(program)
  }

  const tasks: LocalStoreDump['tasks'] = []
  const activity: LocalStoreDump['activity'] = []
  for (let i = 0; i < nTasks; i++) {
    const quadrant = cover(rng, i, [0, 1, 2, 3])
    const status = cover(rng, i, STATUS)
    const dateKind = cover(rng, i, DATE_KINDS)
    const task: LocalStoreDump['tasks'][number] = {
      id: uuid(rng),
      title: `${pick(rng, TASK_VERBS)} ${pick(rng, TASK_NOUNS)} #${i + 1}`,
      urgency: (quadrant & 1) === 1,
      importance: (quadrant & 2) === 2,
      status,
    }
    if (i % 3 !== 2) task.details = i % 3 === 0 ? pick(rng, DETAILS) : DETAILS[2 + (i % 2)]
    if (dateKind === 'past') task.dueDate = new Date(refMs - int(rng, 1, 60) * DAY_MS).toISOString()
    else if (dateKind === 'today') task.dueDate = new Date(refMs).toISOString()
    else if (dateKind === 'future') task.dueDate = new Date(refMs + int(rng, 1, 90) * DAY_MS).toISOString()
    else task.dueDate = null
    if (chance(rng, 0.3)) task.metadata = { source: pick(rng, ['email', 'meeting', 'chat']), estimateHours: int(rng, 1, 16), tags: sample(rng, ['finance', 'people', 'tech', 'ops'], int(rng, 0, 3)) }
    const linkedInitiativeIds = sample(rng, initiatives, int(rng, 0, 3)).map((x) => x.id)
    const linkedProgramIds = sample(rng, programs, int(rng, 0, 3)).map((x) => x.id)
    if (i % 5 !== 4 || linkedInitiativeIds.length > 0) task.linkedInitiativeIds = linkedInitiativeIds
    if (i % 5 !== 4 || linkedProgramIds.length > 0) task.linkedProgramIds = linkedProgramIds
    tasks.push(task)

    const addedMs = refMs - int(rng, 0, 90) * DAY_MS - int(rng, 0, DAY_MS - 1)
    // Same shape the frontend writes; JSON has no undefined, so absent values are omitted.
    const metadata: Record<string, unknown> = { urgency: task.urgency, importance: task.importance }
    if (task.dueDate) metadata.dueDate = task.dueDate
    if (linkedInitiativeIds.length > 0) metadata.linkedInitiativeIds = linkedInitiativeIds
    if (linkedProgramIds.length > 0) metadata.linkedProgramIds = linkedProgramIds
    activity.push({ id: uuid(rng), type: 'task_added', taskId: task.id, taskTitle: task.title, timestamp: new Date(addedMs).toISOString(), metadata })
    if (status === 'done' || status === 'deleted') {
      activity.push({
        id: uuid(rng),
        type: status === 'done' ? 'task_done' : 'task_deleted',
        taskId: task.id,
        taskTitle: task.title,
        timestamp: new Date(Math.min(refMs, addedMs + int(rng, 1, 14) * DAY_MS)).toISOString(),
      })
    }
  }

  return { tasks, activity, persons, initiatives, programs }
}

// ---------------------------------------------------------------------------------------------
// Dump -> wire changes
// ---------------------------------------------------------------------------------------------

type EntityType = Change['entityType']
interface Clock {
  wallMs: number
  counter: number
  deviceId: string
}
type LinkOps = Record<string, { add?: string[]; remove?: string[] }>

const stripUndefined = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/** A value for `key` that differs from `value` and is valid for the field. */
function competingValue(key: string, value: unknown, personIds: readonly string[], refMs: number): unknown {
  const enums: Record<string, readonly string[]> = { ragStatus: RAG, priority: PRIORITY, status: STATUS }
  if (enums[key]) return enums[key].find((v) => v !== value)
  // A different generated person, so the expected state never has a dangling driId.
  if (key === 'driId') return personIds.find((id) => id !== value) ?? null
  if (key === 'targetDate') return value === '2027-01-15' ? isoDay(refMs + 45 * DAY_MS) : '2027-01-15'
  if (key === 'dueDate') return value === '2027-01-15T12:00:00.000Z' ? new Date(refMs + 45 * DAY_MS).toISOString() : '2027-01-15T12:00:00.000Z'
  if (value === null) return `competing ${key}`
  if (typeof value === 'boolean') return !value
  if (typeof value === 'string') return `${value} (b)`
  return { editedBy: 'competing' }
}

export function dumpToChanges(dump: LocalStoreDump, options: ChangeOptions = {}): Change[] {
  const rng = makeRng((options.seed ?? 1) * 7919 + 13)
  const [devA, devB] = options.deviceIds ?? (['device-a', 'device-b'] as const)
  const refMs = Date.parse(`${options.referenceDate ?? DEFAULT_REFERENCE_DATE}T12:00:00.000Z`)
  const raw: unknown[] = []

  const emit = (entityType: EntityType, entityId: string, op: 'upsert' | 'delete', clock: Clock, fields?: Record<string, unknown>, links?: LinkOps): void => {
    const change: Record<string, unknown> = {
      changeId: uuid(rng),
      deviceId: clock.deviceId,
      hlc: { wallMs: clock.wallMs, counter: clock.counter },
      entityType,
      entityId,
      op,
    }
    if (fields && Object.keys(fields).length > 0) change.fields = fields
    if (links && Object.keys(links).length > 0) change.links = links
    raw.push(change)
  }

  // --- Creates: upserts with all fields, link lists as `add`. Clock = createBase + index seconds,
  // devices alternating. Everything is created before any edit (edits start at the reference date).
  const createBase = refMs - 100 * DAY_MS
  const createClock = new Map<string, Clock>()
  let n = 0
  const create = (entityType: EntityType, entityId: string, fields: Record<string, unknown>, links?: LinkOps): void => {
    const clock = { wallMs: createBase + n * 1000, counter: 0, deviceId: n % 2 === 0 ? devA : devB }
    n++
    createClock.set(snapshotKey(entityType, entityId), clock)
    emit(entityType, entityId, 'upsert', clock, fields, links)
  }
  const nonEmpty = (ids: readonly string[] | undefined): LinkOps[string] | undefined => (ids && ids.length > 0 ? { add: [...ids] } : undefined)

  for (const p of dump.persons) {
    create('person', p.id, stripUndefined({ firstname: p.firstname, lastname: p.lastname, title: p.title, avatar: p.avatar }))
  }
  for (const x of dump.initiatives) {
    create('initiative', x.id, stripUndefined({ title: x.title, ragStatus: x.ragStatus, priority: x.priority, needsAttention: x.needsAttention, targetDate: x.targetDate, driId: x.driId }))
  }
  for (const p of dump.programs) {
    const add = nonEmpty(p.initiativeIds)
    create('program', p.id, stripUndefined({ title: p.title, ragStatus: p.ragStatus, priority: p.priority, targetDate: p.targetDate }), add ? { initiativeIds: add } : undefined)
  }
  for (const t of dump.tasks) {
    const links: LinkOps = {}
    const li = nonEmpty(t.linkedInitiativeIds)
    const lp = nonEmpty(t.linkedProgramIds)
    if (li) links.linkedInitiativeIds = li
    if (lp) links.linkedProgramIds = lp
    create('task', t.id, stripUndefined({ title: t.title, urgency: t.urgency, importance: t.importance, status: t.status, details: t.details, dueDate: t.dueDate, metadata: t.metadata }), links)
  }
  for (const a of dump.activity) {
    create('activity', a.id, stripUndefined({ type: a.type, taskId: a.taskId, taskTitle: a.taskTitle, timestamp: a.timestamp, metadata: a.metadata }))
  }

  // --- Edit history ------------------------------------------------------------------------
  const dev = (): string => (chance(rng, 0.5) ? devA : devB)
  let tick = 0
  /** Phase A clock: wallMs strictly increasing, so the last edit of a field wins. */
  const next = (): Clock => ({ wallMs: refMs + ++tick * 1000, counter: 0, deviceId: dev() })

  const personIds = dump.persons.map((x) => x.id)
  const initiativeIds = dump.initiatives.map((x) => x.id)
  const programIds = dump.programs.map((x) => x.id)
  const taskIds = dump.tasks.map((x) => x.id)

  /** A random single-field edit for an entity; `salt` keeps values distinct between competing edits. */
  const fieldEdit = (type: 'task' | 'person' | 'initiative' | 'program', salt: string): Record<string, unknown> => {
    switch (type) {
      case 'task':
        return pick(rng, [
          () => ({ title: `Edited ${salt} ${pick(rng, TASK_NOUNS)}` }),
          () => ({ details: `Edited details ${salt}\nsecond line – ünïcode ✓` }),
          () => ({ details: null }),
          () => ({ urgency: chance(rng, 0.5) }),
          () => ({ status: pick(rng, STATUS) }),
          () => ({ dueDate: new Date(refMs + int(rng, -5, 60) * DAY_MS).toISOString() }),
          () => ({ dueDate: null }),
          () => ({ metadata: { editedBy: salt } }),
        ])()
      case 'person':
        return pick(rng, [
          () => ({ title: `Edited ${salt} ${pick(rng, JOB_TITLES)}` }),
          () => ({ avatar: null }),
          () => ({ lastname: `${pick(rng, LAST_NAMES)}-${salt}` }),
        ])()
      case 'initiative':
        return pick(rng, [
          () => ({ ragStatus: pick(rng, RAG) }),
          () => ({ priority: pick(rng, PRIORITY) }),
          () => ({ title: `Edited ${salt} ${pick(rng, INITIATIVE_NOUNS)}` }),
          () => ({ needsAttention: chance(rng, 0.5) }),
          () => ({ targetDate: null }),
          () => ({ driId: pick(rng, personIds) }),
        ])()
      case 'program':
        return pick(rng, [
          () => ({ ragStatus: pick(rng, RAG) }),
          () => ({ priority: pick(rng, PRIORITY) }),
          () => ({ title: `Edited ${salt} program` }),
          () => ({ targetDate: isoDay(refMs + int(rng, 0, 200) * DAY_MS) }),
        ])()
    }
  }
  const poolFor = { task: taskIds, person: personIds, initiative: initiativeIds, program: programIds } as const
  const randomEntity = (): { type: 'task' | 'person' | 'initiative' | 'program'; id: string } => {
    const type = pick(rng, ['task', 'task', 'task', 'person', 'initiative', 'initiative', 'program'] as const)
    const pool = poolFor[type]
    return { type, id: pick(rng, pool) }
  }

  // Phase A: field edits with strictly increasing clocks.
  const hasEntities = taskIds.length > 0 && personIds.length > 0 && initiativeIds.length > 0 && programIds.length > 0
  if (hasEntities) {
    for (let i = 0; i < 400; i++) {
      const e = randomEntity()
      emit(e.type, e.id, 'upsert', next(), fieldEdit(e.type, `a${i}`))
    }

    // Link edits on tasks and programs. Even j: remove an existing link then re-add it later
    // (present at the end). Odd j: remove it, and an older add arrives afterwards (stays absent).
    const staleAdds: Array<{ type: 'task' | 'program'; id: string; list: string; linkId: string; clock: Clock }> = []
    const linkable: Array<{ type: 'task' | 'program'; id: string; list: string; ids: readonly string[] }> = []
    for (const t of dump.tasks) {
      if (t.linkedInitiativeIds?.length) linkable.push({ type: 'task', id: t.id, list: 'linkedInitiativeIds', ids: t.linkedInitiativeIds })
      if (t.linkedProgramIds?.length) linkable.push({ type: 'task', id: t.id, list: 'linkedProgramIds', ids: t.linkedProgramIds })
    }
    for (const p of dump.programs) if (p.initiativeIds.length) linkable.push({ type: 'program', id: p.id, list: 'initiativeIds', ids: p.initiativeIds })
    const used = new Set<string>()
    for (let j = 0; j < 60 && linkable.length > 0; j++) {
      const l = pick(rng, linkable)
      const linkId = pick(rng, l.ids)
      const key = `${l.id}/${l.list}/${linkId}`
      if (used.has(key)) continue
      used.add(key)
      const removeClock = next()
      emit(l.type, l.id, 'upsert', removeClock, undefined, { [l.list]: { remove: [linkId] } })
      if (j % 2 === 0) {
        emit(l.type, l.id, 'upsert', next(), undefined, { [l.list]: { add: [linkId] } })
      } else {
        staleAdds.push({ ...l, linkId, clock: { ...removeClock, wallMs: removeClock.wallMs - 500, counter: 0 } })
      }
    }
    // Brand-new links (added after create).
    for (let j = 0; j < 30; j++) {
      const t = pick(rng, dump.tasks)
      emit('task', t.id, 'upsert', next(), undefined, { linkedInitiativeIds: { add: [pick(rng, initiativeIds)] } })
      const p = pick(rng, dump.programs)
      emit('program', p.id, 'upsert', next(), undefined, { initiativeIds: { add: [pick(rng, initiativeIds)] } })
    }

    // Phase B: concurrent edits of the same field. Same wallMs and counter: deviceId decides
    // ('device-b' > 'device-a'). Same wallMs, different counters: the larger counter wins.
    // The pair is emitted in random order; the result must not depend on it.
    const concurrentBase = refMs + (tick + 10) * 1000
    for (let j = 0; j < 30; j++) {
      const e = randomEntity()
      const wallMs = concurrentBase + j * 1000
      const sameCounter = j % 2 === 0
      const a: Clock = { wallMs, counter: sameCounter ? 0 : 2, deviceId: devA }
      const b: Clock = { wallMs, counter: sameCounter ? 0 : 1, deviceId: devB }
      const field = fieldEdit(e.type, `c${j}`)
      const key = Object.keys(field)[0]
      const edits: Array<[Clock, Record<string, unknown>]> = [
        [a, field],
        [b, { [key]: competingValue(key, field[key], personIds, refMs) }],
      ]
      if (chance(rng, 0.5)) edits.reverse()
      for (const [clock, fields] of edits) emit(e.type, e.id, 'upsert', clock, fields)
    }
    tick += 100

    // Phase C: deletes with the newest clocks, then edits that arrive for deleted entities.
    const deleted: Array<{ type: 'task' | 'person' | 'initiative' | 'program'; id: string }> = [
      ...sample(rng, personIds, 3).map((id) => ({ type: 'person' as const, id })),
      ...sample(rng, initiativeIds, 4).map((id) => ({ type: 'initiative' as const, id })),
      ...sample(rng, programIds, 1).map((id) => ({ type: 'program' as const, id })),
      ...sample(rng, taskIds, 40).map((id) => ({ type: 'task' as const, id })),
    ]
    for (const d of deleted) emit(d.type, d.id, 'delete', next())
    for (const d of sample(rng, deleted, 10)) emit(d.type, d.id, 'upsert', next(), fieldEdit(d.type, `z${d.id.slice(0, 4)}`))

    // Stale arrivals, pushed last but with old clocks.
    // 1. Edits older than the entity's create lose to the create.
    for (let j = 0; j < 20; j++) {
      const e = randomEntity()
      const created = createClock.get(snapshotKey(e.type, e.id))
      if (!created) continue
      emit(e.type, e.id, 'upsert', { wallMs: created.wallMs - 10_000, counter: 0, deviceId: dev() }, fieldEdit(e.type, `stale${j}`))
    }
    // 2. Late adds that are older than the remove stay absent.
    for (const s of staleAdds) emit(s.type, s.id, 'upsert', s.clock, undefined, { [s.list]: { add: [s.linkId] } })
    // 3. A delete with a very old clock still tombstones (not deleted above, so it shows up as new).
    for (const id of sample(rng, taskIds.filter((x) => !deleted.some((d) => d.id === x)), 2)) {
      emit('task', id, 'delete', { wallMs: 1, counter: 0, deviceId: devA })
    }
  }

  return raw.map((c) => ChangeSchema.parse(c))
}

// ---------------------------------------------------------------------------------------------
// Expected end state (independent of the shared merge code)
// ---------------------------------------------------------------------------------------------

interface Stamp {
  wallMs: number
  counter: number
  deviceId: string
  pos: number
}
/** True if `a` is newer than `b` by (wallMs, counter, deviceId, pos). */
function newerThan(a: Stamp, b: Stamp): boolean {
  if (a.wallMs !== b.wallMs) return a.wallMs > b.wallMs
  if (a.counter !== b.counter) return a.counter > b.counter
  if (a.deviceId !== b.deviceId) return a.deviceId > b.deviceId
  return a.pos > b.pos
}

const LINK_LISTS: Record<string, readonly string[]> = {
  task: ['linkedInitiativeIds', 'linkedProgramIds'],
  program: ['initiativeIds'],
}

export function expectedSnapshots(dump: LocalStoreDump, changes: readonly Change[]): ExpectedSnapshots {
  interface Acc {
    entityType: string
    fields: Map<string, { stamp: Stamp; value: unknown }>
    links: Map<string, Map<string, { stamp: Stamp; present: boolean }>>
    deleted: boolean
  }
  const known = new Set<string>([
    ...dump.persons.map((x) => snapshotKey('person', x.id)),
    ...dump.initiatives.map((x) => snapshotKey('initiative', x.id)),
    ...dump.programs.map((x) => snapshotKey('program', x.id)),
    ...dump.tasks.map((x) => snapshotKey('task', x.id)),
    ...dump.activity.map((x) => snapshotKey('activity', x.id)),
  ])
  const acc = new Map<string, Acc>()

  changes.forEach((c, pos) => {
    const key = snapshotKey(c.entityType, c.entityId)
    if (!known.has(key)) throw new Error(`change for entity not in the dump: ${key}`)
    let e = acc.get(key)
    if (!e) {
      e = { entityType: c.entityType, fields: new Map(), links: new Map(), deleted: false }
      acc.set(key, e)
    }
    if (c.op === 'delete') {
      e.deleted = true
      return
    }
    const stamp: Stamp = { wallMs: c.hlc.wallMs, counter: c.hlc.counter, deviceId: c.deviceId, pos }
    for (const [field, value] of Object.entries(c.fields ?? {})) {
      if (value === undefined) continue
      const cur = e.fields.get(field)
      if (!cur || newerThan(stamp, cur.stamp)) e.fields.set(field, { stamp, value })
    }
    for (const [list, op] of Object.entries((c.links ?? {}) as LinkOps)) {
      const ids = e.links.get(list) ?? new Map<string, { stamp: Stamp; present: boolean }>()
      e.links.set(list, ids)
      const apply = (id: string, present: boolean): void => {
        const cur = ids.get(id)
        if (!cur || newerThan(stamp, cur.stamp)) ids.set(id, { stamp, present })
      }
      // An id in both `add` and `remove` of one change: remove wins (same as merge.ts).
      const removed = new Set(op.remove ?? [])
      for (const id of op.add ?? []) if (!removed.has(id)) apply(id, true)
      for (const id of removed) apply(id, false)
    }
  })

  const out: ExpectedSnapshots = new Map()
  for (const [key, e] of acc) {
    const data: Record<string, unknown> = {}
    for (const [field, { value }] of e.fields) data[field] = value
    for (const list of LINK_LISTS[e.entityType] ?? []) {
      data[list] = [...(e.links.get(list) ?? [])].filter(([, v]) => v.present).map(([id]) => id).sort()
    }
    out.set(key, { deleted: e.deleted, data })
  }
  return out
}
