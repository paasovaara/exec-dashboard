import { z } from 'zod';
import {
  TaskFieldsSchema,
  PersonFieldsSchema,
  InitiativeFieldsSchema,
  ProgramFieldsSchema,
  ActivityFieldsSchema,
  TaskLinksSchema,
  ProgramLinksSchema,
  NoLinksSchema,
  EntityTypeSchema,
} from './entities';

export const HlcSchema = z
  .object({
    wallMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    counter: z.number().int().min(0).max(65535),
  })
  .strict();
export type Hlc = z.infer<typeof HlcSchema>;

const base = {
  changeId: z.string().uuid('Invalid UUID'),
  deviceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid device id'),
  hlc: HlcSchema,
  entityId: z.string().uuid('Invalid UUID'),
  op: z.enum(['upsert', 'delete']),
};

const variant = <T extends string, F extends z.ZodTypeAny, L extends z.ZodTypeAny>(
  entityType: T,
  fields: F,
  links: L,
) =>
  z
    .object({
      ...base,
      entityType: z.literal(entityType),
      fields: fields.optional(),
      links: links.optional(),
    })
    .strict();

const ChangeUnion = z.discriminatedUnion('entityType', [
  variant('task', TaskFieldsSchema, TaskLinksSchema),
  variant('person', PersonFieldsSchema, NoLinksSchema),
  variant('initiative', InitiativeFieldsSchema, NoLinksSchema),
  variant('program', ProgramFieldsSchema, ProgramLinksSchema),
  variant('activity', ActivityFieldsSchema, NoLinksSchema),
]);

export const ChangeSchema = ChangeUnion.superRefine((c, ctx) => {
  if (c.op === 'delete') {
    if (c.fields !== undefined || c.links !== undefined) {
      ctx.addIssue({ code: 'custom', path: [], message: 'Delete must not carry fields or links' });
    }
    return;
  }
  const fieldCount = c.fields ? Object.keys(c.fields).length : 0;
  const linkOps = c.links
    ? Object.values(c.links as Record<string, { add?: unknown[]; remove?: unknown[] } | undefined>).filter(
        (op) => op !== undefined && ((op.add?.length ?? 0) > 0 || (op.remove?.length ?? 0) > 0),
      ).length
    : 0;
  if (fieldCount + linkOps === 0) {
    ctx.addIssue({ code: 'custom', path: [], message: 'Upsert must carry at least one field or link operation' });
  }
});
export type Change = z.infer<typeof ChangeSchema>;

export const PushRequestSchema = z
  .object({ changes: z.array(z.unknown()).min(1, 'At least one change required').max(100, 'Too many changes') });
export type PushRequest = z.infer<typeof PushRequestSchema>;

const IssueSchema = z.object({ path: z.string(), message: z.string() });

export const PushResultSchema = z.discriminatedUnion('status', [
  z.object({ index: z.number().int(), changeId: z.string().optional(), status: z.literal('applied'), seq: z.number().int() }),
  z.object({ index: z.number().int(), changeId: z.string().optional(), status: z.literal('duplicate'), seq: z.number().int() }),
  z.object({
    index: z.number().int(),
    changeId: z.string().optional(),
    status: z.literal('rejected'),
    error: z.enum(['validation_failed', 'incomplete_entity']),
    issues: z.array(IssueSchema),
  }),
]);
export type PushResult = z.infer<typeof PushResultSchema>;

export const PushResponseSchema = z.object({
  results: z.array(PushResultSchema),
  cursor: z.string(),
});
export type PushResponse = z.infer<typeof PushResponseSchema>;

export const SnapshotSchema = z.object({
  entityType: EntityTypeSchema,
  entityId: z.string().uuid(),
  deleted: z.boolean(),
  data: z.record(z.unknown()),
  seq: z.number().int(),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const PullResponseSchema = z.object({
  entities: z.array(SnapshotSchema),
  cursor: z.string(),
  hasMore: z.boolean(),
});
export type PullResponse = z.infer<typeof PullResponseSchema>;

export const ExportSchema = z.object({
  formatVersion: z.literal(1),
  exportedAt: z.string().datetime(),
  cursor: z.string(),
  entities: z.array(SnapshotSchema),
  changes: z.array(
    z.object({ change: ChangeSchema, seq: z.number().int(), receivedAt: z.string().datetime() }),
  ),
});
export type ExportData = z.infer<typeof ExportSchema>;
