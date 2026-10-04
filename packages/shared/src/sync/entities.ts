import { z } from 'zod';
import { TaskSchema } from '../schemas/task';
import { ActivityEventSchema } from '../schemas/activity';
import {
  PersonSchema,
  InitiativeSchema,
  ProgramSchema,
} from '../schemas/critical-objectives';

export const MAX_STRING_LENGTH = 10_000;
export const MAX_METADATA_LENGTH = 10_000;
/**
 * Serialized-length check that never throws. JSON.stringify recurses and can throw RangeError on
 * very deep values (a ~20 KB body can nest 10,000 levels), so the JSON length is computed
 * iteratively and the walk bails out as soon as it exceeds the limit. There is deliberately no
 * depth cap: any value within the limit nests at most ~5,000 levels.
 */
function metadataWithinLimits(value: unknown): boolean {
  let size = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      size += 2 + Math.max(0, v.length - 1);
      for (const child of v) stack.push(child);
    } else if (typeof v === 'object' && v !== null) {
      const entries = Object.entries(v);
      size += 2 + Math.max(0, entries.length - 1);
      for (const [k, child] of entries) {
        size += JSON.stringify(k).length + 1;
        stack.push(child);
      }
    } else if (typeof v === 'string') {
      size += JSON.stringify(v).length;
    } else {
      size += String(v).length; // number, boolean, null (undefined counted conservatively)
    }
    if (size > MAX_METADATA_LENGTH) return false;
  }
  return true;
}

// Fixed messages only: never interpolate input values into validation messages.
const Str = z.string().max(MAX_STRING_LENGTH, 'String exceeds maximum length');
const NonEmptyStr = Str.min(1, 'String must not be empty');
const Uuid = z.string().uuid('Invalid UUID');
const IsoDateTime = z.string().datetime({ offset: true, message: 'Invalid ISO 8601 date-time' }).max(MAX_STRING_LENGTH);
const Metadata = z
  .record(z.unknown())
  .refine(metadataWithinLimits, {
    message: 'Metadata exceeds maximum size',
  });

// Derived from the existing entity schemas: `.pick()` the keys, `.partial()` makes every key
// optional (partial update), `.extend()` overrides keys whose wire semantics differ:
// length caps, `null` clears optional fields (existing schemas use nullable().optional() only on
// some), and ISO date-time strings (TaskSchema.dueDate coerces to Date, which is not a wire type).
export const TaskFieldsSchema = TaskSchema.pick({ urgency: true, importance: true, status: true })
  .partial()
  .extend({
    title: NonEmptyStr.optional(),
    status: TaskSchema.shape.status.unwrap().nullable().optional(),
    details: Str.nullable().optional(),
    dueDate: IsoDateTime.nullable().optional(),
    metadata: Metadata.nullable().optional(),
  })
  .strict();

export const PersonFieldsSchema = PersonSchema.pick({ firstname: true, lastname: true })
  .partial()
  .extend({
    firstname: NonEmptyStr.optional(),
    lastname: NonEmptyStr.optional(),
    title: Str.nullable().optional(),
    avatar: Str.nullable().optional(),
  })
  .strict();

export const InitiativeFieldsSchema = InitiativeSchema.pick({
  ragStatus: true,
  priority: true,
  needsAttention: true,
})
  .partial()
  .extend({
    title: NonEmptyStr.optional(),
    targetDate: Str.nullable().optional(),
    driId: Uuid.nullable().optional(),
  })
  .strict();

export const ProgramFieldsSchema = ProgramSchema.pick({ ragStatus: true, priority: true })
  .partial()
  .extend({
    title: NonEmptyStr.optional(),
    targetDate: Str.nullable().optional(),
  })
  .strict();

export const ActivityFieldsSchema = ActivityEventSchema.pick({ type: true, taskId: true })
  .partial()
  .extend({
    taskTitle: Str.optional(),
    timestamp: IsoDateTime.optional(),
    metadata: Metadata.nullable().optional(),
  })
  .strict();

export const EntityTypeSchema = z.enum(['task', 'person', 'initiative', 'program', 'activity']);
export type EntityType = z.infer<typeof EntityTypeSchema>;

/** Keys that must be present (after merging all changes) for an entity to exist. */
export const CREATE_REQUIRED_KEYS = {
  task: ['title', 'urgency', 'importance'],
  person: ['firstname', 'lastname'],
  initiative: ['title', 'ragStatus', 'priority', 'needsAttention'],
  program: ['title', 'ragStatus', 'priority'],
  activity: ['type', 'taskId', 'taskTitle', 'timestamp'],
} as const satisfies Record<EntityType, readonly string[]>;

export const LINK_LIST_NAMES = {
  task: ['linkedInitiativeIds', 'linkedProgramIds'],
  person: [],
  initiative: [],
  program: ['initiativeIds'],
  activity: [],
} as const satisfies Record<EntityType, readonly string[]>;

export const LinkOpSchema = z
  .object({
    add: z.array(Uuid).optional(),
    remove: z.array(Uuid).optional(),
  })
  .strict();
export type LinkOp = z.infer<typeof LinkOpSchema>;

export const TaskLinksSchema = z
  .object({ linkedInitiativeIds: LinkOpSchema.optional(), linkedProgramIds: LinkOpSchema.optional() })
  .strict();
export const ProgramLinksSchema = z.object({ initiativeIds: LinkOpSchema.optional() }).strict();
export const NoLinksSchema = z.object({}).strict();

export type TaskFields = z.infer<typeof TaskFieldsSchema>;
export type PersonFields = z.infer<typeof PersonFieldsSchema>;
export type InitiativeFields = z.infer<typeof InitiativeFieldsSchema>;
export type ProgramFields = z.infer<typeof ProgramFieldsSchema>;
export type ActivityFields = z.infer<typeof ActivityFieldsSchema>;
