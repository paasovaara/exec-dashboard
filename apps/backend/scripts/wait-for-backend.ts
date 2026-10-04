/**
 * Readiness check for `npm run dev:all`. Polls the local backend's /health until it
 * returns 200, then exits 0 (leaving the other dev:all processes running). Exits 1 if
 * the backend is not healthy in time, which makes concurrently stop everything.
 * `tsx watch` stays alive when the backend crashes on start (e.g. port in use), so
 * this timeout is how dev:all notices a backend that failed to start.
 * Edge case: a different healthy process already on 8787 makes this pass even if our
 * backend failed with EADDRINUSE (the backend's own error line is still printed).
 */
export {} // marks this file as a module so top-level await typechecks

const url = process.env.BACKEND_HEALTH_URL ?? 'http://localhost:8787/health'
const timeoutMs = 60_000

let lastProblem = 'no response'
const deadline = Date.now() + timeoutMs
while (Date.now() < deadline) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2_000) })
    if (res.ok) {
      console.log(`backend is healthy (${url})`)
      process.exit(0)
    }
    lastProblem = `last status: ${res.status}`
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } }
    lastProblem = `last error: ${e.cause?.code ?? e.name}`
  }
  await new Promise((resolve) => setTimeout(resolve, 500))
}
console.error(`backend did not become healthy within ${timeoutMs / 1000}s (${url}; ${lastProblem})`)
process.exit(1)
