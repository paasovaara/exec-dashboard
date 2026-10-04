import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('startup guard (dev-auth guard)', () => {
  it('Production environment: server exits non-zero and states the reason', async () => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AUTH_MODE: 'dev',
      NODE_ENV: 'production',
      DYNAMODB_ENDPOINT: 'http://localhost:8000',
    }
    for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE']) {
      delete env[k]
    }
    env.AWS_SHARED_CREDENTIALS_FILE = '/nonexistent/credentials'
    env.AWS_CONFIG_FILE = '/nonexistent/config'

    const err = await execFileAsync('npx', ['tsx', 'src/server.ts'], {
      cwd: backendDir,
      env,
      timeout: 20000,
    }).then(
      () => null,
      (e: unknown) => e as { code?: unknown; stdout?: string; stderr?: string },
    )
    expect(err).not.toBeNull()
    expect(typeof err?.code === 'number' && err.code !== 0).toBe(true)
    expect(`${err?.stdout}${err?.stderr}`).toContain('dev sign-in is not allowed in production')
  })
})
