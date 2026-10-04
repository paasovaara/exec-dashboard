export interface Clock {
  wallMs: number;
  counter: number;
  deviceId: string;
  seq: number;
}

function cmp<T extends number | string>(a: T, b: T): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Orders by wallMs, counter, deviceId (plain code-unit compare, not locale), then seq. */
export function compareClock(a: Clock, b: Clock): number {
  return (
    cmp(a.wallMs, b.wallMs) ||
    cmp(a.counter, b.counter) ||
    cmp(a.deviceId, b.deviceId) ||
    cmp(a.seq, b.seq)
  );
}
