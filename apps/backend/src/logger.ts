import { Logger } from '@aws-lambda-powertools/logger'

export const COMPONENT = 'exec-dashboard-backend'

export interface LoggerOptions {
  version: string
  /**
   * Receives each finished JSON log line instead of stdout/stderr. For tests only;
   * production leaves it unset so Powertools writes to the process streams.
   */
  sink?: (line: string) => void
}

/**
 * Powertools JSON logger (`level`, `timestamp`, `service` = component, `version`).
 * Powertools has no public output hook (its `console` field is private), so for the
 * test sink we replace that field with a fake console; the JSON formatting stays Powertools'.
 */
export function createLogger({ version, sink }: LoggerOptions): Logger {
  const logger = new Logger({
    serviceName: COMPONENT,
    persistentKeys: { version },
  })
  if (sink) {
    const write = (line: unknown) => sink(String(line))
    const fake = { debug: write, info: write, warn: write, error: write, log: write }
    ;(logger as unknown as { console: typeof fake }).console = fake
  }
  return logger
}
