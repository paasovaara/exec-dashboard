import { z } from 'zod';
import type { Change, Snapshot } from './change';
import { compareClock } from './clock';
import type { Clock } from './clock';
import { CREATE_REQUIRED_KEYS, LINK_LIST_NAMES } from './entities';
import type { EntityType } from './entities';

const ClockSchema = z.object({
  wallMs: z.number().int(),
  counter: z.number().int(),
  deviceId: z.string(),
  seq: z.number().int(),
});

/**
 * Stored per-entity merge state (design §2). Plain objects only (no Map/Set/undefined values)
 * so it can be persisted as-is with the DynamoDB DocumentClient and read back with this schema.
 */
export const EntityStateSchema = z.object({
  fields: z.record(z.unknown()),
  clocks: z.record(ClockSchema),
  links: z.record(z.record(z.object({ present: z.boolean(), clock: ClockSchema }))),
  deleted: z.object({ clock: ClockSchema }).nullable(),
  createdSeq: z.number().int(),
  seq: z.number().int(),
});
export type EntityState = z.infer<typeof EntityStateSchema>;

export type ApplyResult = { ok: true; state: EntityState } | { ok: false; error: 'incomplete_entity' };

const newer = (incoming: Clock, existing: Clock | undefined): boolean =>
  existing === undefined || compareClock(incoming, existing) > 0;

/**
 * Own-property read/write helpers. Keys come from client input, so reserved names such as
 * `__proto__` or `constructor` must never resolve to inherited members (which would e.g. make
 * `clocks.constructor` look like an existing clock) nor invoke the `__proto__` setter on write.
 */
const own = <T>(obj: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(obj, key) ? obj[key] : undefined;
const setOwn = <T>(obj: Record<string, T>, key: string, value: T): void => {
  Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
};

/**
 * Applies one change to an entity's state. Pure: returns a new state, never mutates `state`.
 *
 * - Fields: per-field last-writer-wins by (wallMs, counter, deviceId, seq). `null` is stored as
 *   `null` (cleared) and shows up as `null` in the snapshot.
 * - Links: each id in each list is decided on its own by the same clock order. If one change both
 *   adds and removes the same id, remove wins.
 * - Delete: sets a tombstone and never clears fields or links. The tombstone keeps the greatest
 *   delete clock seen (order-independent). Once deleted, the entity stays deleted; later upserts
 *   still merge their fields/links so history and export show the latest values.
 * - Completeness: checked only when there is no prior state; a first `delete` creates a
 *   tombstone-only state without a check.
 * - An older change is still `ok: true` (the caller records it in history) and only bumps `seq`.
 */
export function applyChange(state: EntityState | undefined, change: Change, seq: number): ApplyResult {
  const clock: Clock = {
    wallMs: change.hlc.wallMs,
    counter: change.hlc.counter,
    deviceId: change.deviceId,
    seq,
  };

  const next: EntityState = state
    ? {
        fields: { ...state.fields },
        clocks: { ...state.clocks },
        links: Object.fromEntries(Object.entries(state.links).map(([k, v]) => [k, { ...v }])),
        deleted: state.deleted,
        createdSeq: state.createdSeq,
        seq,
      }
    : { fields: {}, clocks: {}, links: {}, deleted: null, createdSeq: seq, seq };

  if (change.op === 'delete') {
    if (next.deleted === null || newer(clock, next.deleted.clock)) {
      next.deleted = { clock };
    }
    return { ok: true, state: next };
  }

  for (const [key, value] of Object.entries(change.fields ?? {})) {
    if (value === undefined) continue; // keep the state free of undefined values
    if (newer(clock, own(next.clocks, key))) {
      setOwn(next.fields, key, value);
      setOwn(next.clocks, key, clock);
    }
  }

  const links = (change.links ?? {}) as Record<string, { add?: string[]; remove?: string[] } | undefined>;
  for (const [list, op] of Object.entries(links)) {
    if (!op) continue;
    const removed = new Set(op.remove ?? []);
    const ops: Array<[string, boolean]> = [
      ...(op.add ?? []).filter((id) => !removed.has(id)).map((id): [string, boolean] => [id, true]),
      ...[...removed].map((id): [string, boolean] => [id, false]),
    ];
    if (ops.length === 0) continue;
    const entries = { ...(own(next.links, list) ?? {}) };
    setOwn(next.links, list, entries);
    for (const [id, present] of ops) {
      if (newer(clock, own(entries, id)?.clock)) {
        setOwn(entries, id, { present, clock });
      }
    }
  }

  if (state === undefined) {
    const required: readonly string[] = CREATE_REQUIRED_KEYS[change.entityType];
    if (!required.every((k) => own(next.fields, k) !== undefined && own(next.fields, k) !== null)) {
      return { ok: false, error: 'incomplete_entity' };
    }
  }

  return { ok: true, state: next };
}

/** Projects a state to its wire snapshot: fields as stored (cleared = null), link lists as sorted present ids. */
export function toSnapshot(entityType: EntityType, entityId: string, state: EntityState): Snapshot {
  const data: Record<string, unknown> = { ...state.fields };
  for (const list of LINK_LIST_NAMES[entityType] as readonly string[]) {
    data[list] = Object.entries(own(state.links, list) ?? {})
      .filter(([, v]) => v.present)
      .map(([id]) => id)
      .sort();
  }
  return { entityType, entityId, deleted: state.deleted !== null, data, seq: state.seq };
}
