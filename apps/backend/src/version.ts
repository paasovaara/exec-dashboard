import { readFileSync } from 'node:fs'

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

/** Backend version, single source of truth is apps/backend/package.json. */
export const version: string = pkg.version
