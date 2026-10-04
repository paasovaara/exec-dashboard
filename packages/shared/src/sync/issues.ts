import type { ZodError, ZodIssue } from 'zod';

export interface WireIssue {
  path: string;
  message: string;
}

// Messages are derived from the issue code only (never from zod's default text, which can
// echo the received input value, e.g. invalid_enum_value). Custom issues use our own fixed text.
function messageFor(issue: ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.received === 'undefined' ? 'Required' : 'Invalid type';
    case 'unrecognized_keys':
      return 'Unknown field';
    case 'invalid_enum_value':
    case 'invalid_literal':
      return 'Invalid value';
    case 'invalid_union':
    case 'invalid_union_discriminator':
      return 'Invalid value';
    case 'too_small':
      return 'Value too small or empty';
    case 'too_big':
      return 'Value too large';
    case 'invalid_string':
      return 'Invalid format';
    case 'custom':
      return issue.message;
    default:
      return 'Invalid value';
  }
}

/** Converts a ZodError into value-free issues. Unknown keys become one issue per key. */
export function zodIssuesToWire(error: ZodError): WireIssue[] {
  const out: WireIssue[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.push({ path: [...issue.path, key.slice(0, 64)].join('.'), message: 'Unknown field' });
      }
    } else {
      out.push({ path: issue.path.join('.'), message: messageFor(issue) });
    }
  }
  return out;
}
