import { describe, it, expect } from 'vitest';
import { applyChange, toSnapshot, ChangeSchema, SnapshotSchema, EntityStateSchema } from '../index';
import type { Change, EntityState } from '../index';

const TASK = '550e8400-e29b-41d4-a716-446655440000';
const PROG = '550e8400-e29b-41d4-a716-446655440001';
const X = '550e8400-e29b-41d4-a716-4466554400aa';
const Y = '550e8400-e29b-41d4-a716-4466554400bb';
const Z = '550e8400-e29b-41d4-a716-4466554400cc';

let n = 0;
const changeId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

/** Builds a change and validates it so tests only use wire-valid input. */
function mk(over: Record<string, unknown>): Change {
  return ChangeSchema.parse({
    changeId: changeId(),
    deviceId: 'dev',
    hlc: { wallMs: 1000, counter: 0 },
    entityType: 'task',
    entityId: TASK,
    op: 'upsert',
    ...over,
  });
}
const hlc = (wallMs: number, counter = 0) => ({ hlc: { wallMs, counter } });
const taskFields = { title: 'T', urgency: true, importance: false };

/** Applies changes in order with seq 1..n; fails the test on any rejection. */
function run(changes: Change[], start?: EntityState): EntityState {
  let state = start;
  changes.forEach((c, i) => {
    const r = applyChange(state, c, (start?.seq ?? 0) + i + 1);
    if (!r.ok) throw new Error(`rejected: ${r.error}`);
    state = r.state;
  });
  return state as EntityState;
}

const createTask = () => mk({ ...hlc(100), fields: taskFields });
const createProgram = () =>
  mk({ ...hlc(100), entityType: 'program', entityId: PROG, fields: { title: 'P', ragStatus: 'green', priority: 'P1' } });
const progLinks = (wallMs: number, links: Record<string, unknown>, deviceId = 'dev') =>
  mk({ ...hlc(wallMs), deviceId, entityType: 'program', entityId: PROG, links: { initiativeIds: links } });
const ids = (s: EntityState) => toSnapshot('program', PROG, s).data.initiativeIds;

describe('applyChange: completeness', () => {
  it('rejects a create without a required field', () => {
    expect(applyChange(undefined, mk({ fields: { title: 'only' } }), 1)).toEqual({
      ok: false,
      error: 'incomplete_entity',
    });
  });

  it('rejects a create with links but missing one required field', () => {
    const r = applyChange(undefined, mk({ fields: { title: 'T', urgency: true }, links: { linkedProgramIds: { add: [PROG] } } }), 1);
    expect(r.ok).toBe(false);
  });

  it('accepts a complete create and sets createdSeq and seq', () => {
    const s = run([createTask()]);
    expect(s.fields).toEqual(taskFields);
    expect(s.createdSeq).toBe(1);
    expect(s.seq).toBe(1);
    expect(s.deleted).toBeNull();
  });

  it('partial update of existing entity changes only that field', () => {
    const s = run([createTask(), mk({ ...hlc(200), fields: { details: 'd' } })]);
    expect(s.fields).toEqual({ ...taskFields, details: 'd' });
    expect(s.createdSeq).toBe(1);
    expect(s.seq).toBe(2);
  });

  it('stores a cleared optional field as null and shows null in the snapshot', () => {
    const s = run([
      createTask(),
      mk({ ...hlc(200), fields: { details: 'd' } }),
      mk({ ...hlc(300), fields: { details: null } }),
    ]);
    expect(s.fields.details).toBeNull();
    expect(toSnapshot('task', TASK, s).data.details).toBeNull();
  });
});

describe('applyChange: per-field LWW', () => {
  it('different fields edited concurrently are both kept', () => {
    const s = run([
      createTask(),
      mk({ ...hlc(200), deviceId: 'A', fields: { title: 'New' } }),
      mk({ ...hlc(150), deviceId: 'B', fields: { dueDate: '2026-01-01T00:00:00Z' } }),
    ]);
    expect(s.fields.title).toBe('New');
    expect(s.fields.dueDate).toBe('2026-01-01T00:00:00Z');
  });

  it('same field, older clock arriving later is ok but does not change the field', () => {
    const s1 = run([createTask(), mk({ ...hlc(2000), fields: { title: 'B' } })]);
    const r = applyChange(s1, mk({ ...hlc(1000), fields: { title: 'A' } }), 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.fields.title).toBe('B');
    expect(r.state.seq).toBe(3); // seq always advances
  });

  it('equal wall time: higher counter wins regardless of order', () => {
    const c1 = mk({ ...hlc(500, 1), fields: { title: 'one' } });
    const c2 = mk({ ...hlc(500, 2), fields: { title: 'two' } });
    expect(run([createTask(), c1, c2]).fields.title).toBe('two');
    expect(run([createTask(), c2, c1]).fields.title).toBe('two');
  });

  it('equal clock: device b beats device a regardless of order', () => {
    const a = mk({ ...hlc(500, 3), deviceId: 'a', fields: { title: 'from a' } });
    const b = mk({ ...hlc(500, 3), deviceId: 'b', fields: { title: 'from b' } });
    expect(run([createTask(), a, b]).fields.title).toBe('from b');
    expect(run([createTask(), b, a]).fields.title).toBe('from b');
  });

  it('equal HLC and device: the later-applied change (higher seq) wins', () => {
    const c1 = mk({ ...hlc(500, 3), fields: { title: 'first' } });
    const c2 = mk({ ...hlc(500, 3), fields: { title: 'second' } });
    expect(run([createTask(), c1, c2]).fields.title).toBe('second');
    expect(run([createTask(), c2, c1]).fields.title).toBe('first');
  });
});

describe('applyChange: link sets', () => {
  it('concurrent additions are both kept', () => {
    const s = run([createProgram(), progLinks(200, { add: [X] }, 'A'), progLinks(200, { add: [Y] }, 'B')]);
    expect(ids(s)).toEqual([X, Y]);
  });

  it('remove then stale add leaves the id absent', () => {
    const s = run([createProgram(), progLinks(150, { add: [X] }), progLinks(2000, { remove: [X] }), progLinks(1000, { add: [X] })]);
    expect(ids(s)).toEqual([]);
    expect(s.links.initiativeIds[X].present).toBe(false);
  });

  it('re-add after remove with a newer clock makes the id present', () => {
    const s = run([createProgram(), progLinks(200, { add: [X] }), progLinks(300, { remove: [X] }), progLinks(400, { add: [X] })]);
    expect(ids(s)).toEqual([X]);
  });

  it('operations on different ids are independent', () => {
    const s = run([createProgram(), progLinks(500, { add: [X] }), progLinks(100, { add: [Y] })]);
    expect(ids(s)).toEqual([X, Y]);
  });

  it('add and remove of the same id in one change: remove wins', () => {
    const s = run([createProgram(), progLinks(200, { add: [X, Y], remove: [X] })]);
    expect(ids(s)).toEqual([Y]);
    expect(s.links.initiativeIds[X].present).toBe(false);
  });
});

describe('applyChange: tombstones', () => {
  const del = (wallMs: number) => mk({ ...hlc(wallMs), op: 'delete' });

  it('delete wins over a newer edit, and the edit is still merged', () => {
    const s = run([createTask(), del(200), mk({ ...hlc(900), fields: { title: 'Edited' } })]);
    expect(s.deleted).not.toBeNull();
    expect(s.fields.title).toBe('Edited');
    expect(toSnapshot('task', TASK, s).deleted).toBe(true);
  });

  it('deleted data is kept (fields and links intact)', () => {
    const s = run([
      mk({ ...hlc(100), fields: { ...taskFields, details: 'D' }, links: { linkedProgramIds: { add: [PROG] } } }),
      del(200),
    ]);
    const snap = toSnapshot('task', TASK, s);
    expect(snap.deleted).toBe(true);
    expect(snap.data).toMatchObject({ title: 'T', details: 'D', linkedProgramIds: [PROG] });
  });

  it('delete before create: tombstone-only state, then create is ok and stays deleted', () => {
    const r1 = applyChange(undefined, del(100), 1);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.state.fields).toEqual({});
    expect(r1.state.createdSeq).toBe(1);
    // even an incomplete upsert is applied onto the tombstone-only state
    const r2 = applyChange(r1.state, mk({ ...hlc(200), fields: { title: 'only' } }), 2);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.deleted).not.toBeNull();
    expect(r2.state.fields.title).toBe('only');
  });

  it('delete before create: a complete create upsert is applied and the entity stays deleted', () => {
    const r1 = applyChange(undefined, del(100), 1);
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const r2 = applyChange(r1.state, mk({ ...hlc(200), fields: taskFields }), 2);
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.state.deleted?.clock.wallMs).toBe(100);
    expect(r2.state.fields).toEqual(taskFields);
    expect(r2.state.createdSeq).toBe(1);
    const snap = toSnapshot('task', TASK, r2.state);
    expect(snap.deleted).toBe(true);
    expect(snap.data).toMatchObject(taskFields);
  });

  it('tombstone keeps the greatest delete clock regardless of order', () => {
    const a = run([createTask(), del(300), del(200)]);
    const b = run([createTask(), del(200), del(300)]);
    expect(a.deleted?.clock.wallMs).toBe(300);
    expect(b.deleted?.clock.wallMs).toBe(300);
  });
});

describe('toSnapshot', () => {
  it('returns sorted present ids only, empty arrays for untouched lists, and validates', () => {
    const s = run([createProgram(), progLinks(200, { add: [Z, X, Y] }), progLinks(300, { remove: [Y] })]);
    const snap = toSnapshot('program', PROG, s);
    expect(snap.data.initiativeIds).toEqual([X, Z]);
    expect(SnapshotSchema.safeParse(snap).success).toBe(true);
    expect(snap.seq).toBe(3);

    const t = toSnapshot('task', TASK, run([createTask()]));
    expect(t.data).toEqual({ ...taskFields, linkedInitiativeIds: [], linkedProgramIds: [] });
    expect(SnapshotSchema.safeParse(t).success).toBe(true);
  });
});

describe('purity and persistence', () => {
  it('does not mutate the input state', () => {
    const s = run([createProgram(), progLinks(200, { add: [X] })]);
    const before = structuredClone(s);
    applyChange(s, progLinks(300, { remove: [X], add: [Y] }), 3);
    applyChange(s, mk({ ...hlc(300), entityType: 'program', entityId: PROG, fields: { title: 'Q' } }), 4);
    applyChange(s, mk({ ...hlc(300), entityType: 'program', entityId: PROG, op: 'delete' }), 5);
    expect(s).toEqual(before);
  });

  it('state is plain JSON (round-trips and validates with EntityStateSchema)', () => {
    const s = run([createProgram(), progLinks(200, { add: [X] }), mk({ ...hlc(300), entityType: 'program', entityId: PROG, op: 'delete' })]);
    const round = JSON.parse(JSON.stringify(s));
    expect(round).toEqual(s);
    expect(EntityStateSchema.parse(round)).toEqual(s);
  });
});

describe('order independence', () => {
  function permutations<T>(xs: T[]): T[][] {
    if (xs.length <= 1) return [xs];
    return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
  }
  /** Fields and link presence only; clocks carry seq, which depends on apply order. */
  const view = (s: EntityState) => ({ snap: toSnapshot('task', TASK, s).data, deleted: s.deleted !== null });

  it('every permutation of distinct-clock upserts yields the same fields and links', () => {
    const changes = [
      mk({ ...hlc(100), deviceId: 'a', fields: { ...taskFields, details: 'a' }, links: { linkedProgramIds: { add: [X] } } }),
      mk({ ...hlc(200), deviceId: 'b', fields: { title: 'B', details: 'b' }, links: { linkedProgramIds: { remove: [X], add: [Y] } } }),
      mk({ ...hlc(200, 1), deviceId: 'a', fields: { title: 'C', urgency: false }, links: { linkedProgramIds: { add: [Z] } } }),
      mk({ ...hlc(150), deviceId: 'c', fields: { details: null }, links: { linkedProgramIds: { add: [X] } } }),
    ];
    const base = run([mk({ ...hlc(1), fields: taskFields })]);
    const results = permutations(changes).map((p) => view(run(p, base)));
    expect(results).toHaveLength(24);
    for (const r of results) expect(r).toEqual(results[0]);
    expect(results[0].snap).toMatchObject({ title: 'C', urgency: false, details: 'b', linkedProgramIds: [Y, Z] });
  });
});

describe('reserved keys', () => {
  it('fields and link ids named __proto__/constructor do not pollute prototypes and merge deterministically', () => {
    // Passed directly (no schema), as JSON.parse would produce them from a hostile payload.
    const fields = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":"c","toString":"t","title":"T","urgency":true,"importance":false}');
    const links = JSON.parse('{"__proto__":{"add":["' + X + '"]},"linkedProgramIds":{"add":["__proto__","constructor"]}}');
    const change = {
      changeId: changeId(),
      deviceId: 'dev',
      hlc: { wallMs: 100, counter: 0 },
      entityType: 'task',
      entityId: TASK,
      op: 'upsert',
      fields,
      links,
    } as unknown as Change;

    const a = applyChange(undefined, change, 1);
    const b = applyChange(undefined, change, 1);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    for (const obj of [a.state.fields, a.state.clocks, a.state.links, a.state.links.linkedProgramIds]) {
      expect(Object.getPrototypeOf(obj)).toBe(Object.prototype);
    }
    // Reserved names are stored as ordinary own data, not dropped as "older than an inherited clock".
    expect(Object.hasOwn(a.state.fields, '__proto__')).toBe(true);
    expect(a.state.fields.constructor).toBe('c');
    expect(a.state.fields.toString).toBe('t');
    expect(Object.getOwnPropertyDescriptor(a.state.clocks, 'constructor')?.value).toMatchObject({ seq: 1 });
    expect(Object.hasOwn(a.state.links, '__proto__')).toBe(true);
    expect(toSnapshot('task', TASK, a.state).data.linkedProgramIds).toEqual(['__proto__', 'constructor']);

    expect(JSON.stringify(a.state)).toBe(JSON.stringify(b.state));
    // A later change to the same reserved field follows normal LWW.
    const later = { ...change, hlc: { wallMs: 200, counter: 0 }, fields: JSON.parse('{"constructor":"c2"}'), links: undefined } as unknown as Change;
    const c = applyChange(a.state, later, 2);
    expect(c.ok && c.state.fields.constructor).toBe('c2');
  });
});
