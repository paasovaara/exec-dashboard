import { describe, it, expect } from 'vitest';
import { ChangeSchema, PushRequestSchema, compareClock, zodIssuesToWire } from './index';

const U = '550e8400-e29b-41d4-a716-446655440000';
const U2 = '550e8400-e29b-41d4-a716-446655440001';

const mk = (over: Record<string, unknown>) => ({
  changeId: U,
  deviceId: 'dev_1',
  hlc: { wallMs: 1, counter: 0 },
  entityType: 'task',
  entityId: U2,
  op: 'upsert',
  ...over,
});
const taskFields = { title: 't', urgency: true, importance: false };

function issues(input: unknown) {
  const r = ChangeSchema.safeParse(input);
  return r.success ? null : zodIssuesToWire(r.error);
}

describe('ChangeSchema', () => {
  it('accepts a valid task upsert with a link add', () => {
    const r = ChangeSchema.safeParse(
      mk({ fields: taskFields, links: { linkedProgramIds: { add: [U] } } }),
    );
    expect(r.success).toBe(true);
  });

  it('rejects unknown field with path fields.ragStatus', () => {
    const i = issues(mk({ entityType: 'person', fields: { ragStatus: 'red' } }));
    expect(i?.some((x) => x.path === 'fields.ragStatus')).toBe(true);
  });

  it('rejects wrong field type', () => {
    const i = issues(mk({ entityType: 'initiative', fields: { priority: 'P9' } }));
    expect(i?.some((x) => x.path === 'fields.priority')).toBe(true);
  });

  it('rejects empty upserts', () => {
    expect(ChangeSchema.safeParse(mk({})).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ fields: {} })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ links: { linkedProgramIds: {} } })).success).toBe(false);
  });

  it('deeply nested metadata fails validation without throwing', () => {
    const deep = '['.repeat(20_000) + ']'.repeat(20_000);
    const metadata = { a: JSON.parse(deep) as unknown };
    expect(() => ChangeSchema.safeParse(mk({ fields: { metadata } }))).not.toThrow();
    expect(ChangeSchema.safeParse(mk({ fields: { metadata } })).success).toBe(false);
    // Maximum depth that still fits in 10,000 serialized chars is accepted.
    const ok = { a: JSON.parse('['.repeat(4_990) + ']'.repeat(4_990)) as unknown };
    expect(ChangeSchema.safeParse(mk({ fields: { metadata: ok } })).success).toBe(true);
  });
  it('enforces string and metadata limits', () => {
    expect(ChangeSchema.safeParse(mk({ fields: { details: 'x'.repeat(10_000) } })).success).toBe(true);
    expect(ChangeSchema.safeParse(mk({ fields: { details: 'x'.repeat(10_001) } })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ fields: { metadata: { a: 'x'.repeat(10_000) } } })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ fields: { metadata: { a: 'ok' } } })).success).toBe(true);
  });

  it('rejects null on required fields, accepts null on optional', () => {
    expect(ChangeSchema.safeParse(mk({ fields: { title: null } })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ fields: { details: null, dueDate: null } })).success).toBe(true);
  });

  it('delete must not carry fields or links', () => {
    expect(ChangeSchema.safeParse(mk({ op: 'delete', fields: taskFields })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ op: 'delete', links: { linkedProgramIds: { add: [U] } } })).success).toBe(false);
    expect(ChangeSchema.safeParse(mk({ op: 'delete' })).success).toBe(true);
  });

  it('rejects link lists not belonging to the type', () => {
    const r = ChangeSchema.safeParse(
      mk({ entityType: 'person', fields: { firstname: 'a' }, links: { initiativeIds: { add: [U] } } }),
    );
    expect(r.success).toBe(false);
  });

  it('issue mapper never leaks input values', () => {
    const i = issues(
      mk({ fields: { title: 'secret-marker', priority: 'secret-marker' }, entityType: 'initiative', extra: 'secret-marker' }),
    );
    expect(i && i.length).toBeGreaterThan(0);
    expect(JSON.stringify(i)).not.toContain('secret-marker');
    const j = issues(mk({ entityType: 'initiative', fields: { priority: 'secret-marker' } }));
    expect(JSON.stringify(j)).not.toContain('secret-marker');
  });
});

describe('review follow-ups', () => {
  it('accepts UTC offsets in date-times', () => {
    expect(ChangeSchema.safeParse(mk({ fields: { dueDate: '2026-01-01T10:00:00+02:00' } })).success).toBe(true);
  });
  it('empty link add alone is an empty upsert', () => {
    expect(ChangeSchema.safeParse(mk({ links: { linkedProgramIds: { add: [] } } })).success).toBe(false);
  });
  it('rejects null urgency', () => {
    expect(ChangeSchema.safeParse(mk({ fields: { urgency: null } })).success).toBe(false);
  });
  it('does not leak unknown-key values or metadata contents', () => {
    const a = issues(mk({ fields: { ...taskFields, bogus: 'secret-marker' } }));
    expect(JSON.stringify(a)).not.toContain('secret-marker');
    const b = issues(mk({ fields: { metadata: { k: 'secret-marker'.repeat(1000) } } }));
    expect(b).not.toBeNull();
    expect(JSON.stringify(b)).not.toContain('secret-marker');
  });
  it('truncates echoed unknown key names', () => {
    const i = issues(mk({ fields: { ...taskFields, ['k'.repeat(500)]: 1 } }));
    expect(i?.every((x) => x.path.length <= 'fields.'.length + 64)).toBe(true);
  });
  it('push envelope tolerates extra keys', () => {
    expect(PushRequestSchema.safeParse({ changes: [{}], extra: 1 }).success).toBe(true);
  });
  it('link ops are not capped at 1000', () => {
    const add = Array.from({ length: 1001 }, () => U);
    expect(ChangeSchema.safeParse(mk({ links: { linkedProgramIds: { add } } })).success).toBe(true);
  });
});

describe('compareClock', () => {
  const c = { wallMs: 1, counter: 1, deviceId: 'b', seq: 1 };
  it('orders by wallMs, counter, deviceId, seq', () => {
    expect(compareClock({ ...c, wallMs: 2 }, { ...c, counter: 9, deviceId: 'z', seq: 9 })).toBeGreaterThan(0);
    expect(compareClock({ ...c, counter: 0 }, { ...c, deviceId: 'a' })).toBeLessThan(0);
    expect(compareClock({ ...c, deviceId: 'a' }, { ...c, seq: 0 })).toBeLessThan(0);
    expect(compareClock({ ...c, seq: 2 }, c)).toBeGreaterThan(0);
    expect(compareClock(c, { ...c })).toBe(0);
  });
  it('compares deviceId without locale', () => {
    expect(compareClock({ ...c, deviceId: 'B' }, { ...c, deviceId: 'a' })).toBeLessThan(0);
  });
});
