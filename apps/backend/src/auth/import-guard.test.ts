import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// Typed linting only accepts files that exist in the TS project, so the checks lint the given
// code under the path of an existing file (lintText never touches disk): no fixtures to clean up.
const eslint = new ESLint({ cwd: backendDir })

async function restrictedImportErrors(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(backendDir, file) })
  return result.messages.filter((m) => m.ruleId === 'no-restricted-imports')
}

describe('dev module import restriction (dev-auth guard)', () => {
  it.each([
    ['src/config.ts', "import { devAuthenticator } from '../auth/dev.ts'\nvoid devAuthenticator\n"],
    ['src/config.ts', "import { devAuthenticator } from '../auth/dev'\nvoid devAuthenticator\n"],
    ['src/auth/authenticator.ts', "import { devAuthenticator } from './dev.ts'\nvoid devAuthenticator\n"],
    ['src/auth/authenticator.ts', "import { devAuthenticator } from './dev'\nvoid devAuthenticator\n"],
    ['src/app.ts', "import { devAuthenticator } from './auth/dev.ts'\nvoid devAuthenticator\n"],
    ['src/app.ts', "import { devAuthenticator } from './auth/dev.js'\nvoid devAuthenticator\n"],
  ])('rejects import from %s: %s', async (file, code) => {
    const errors = await restrictedImportErrors(code, file)
    expect(errors).toHaveLength(1)
  })

  it.each([
    ['src/app.ts', "void import('./auth/dev.ts')\n"],
    ['src/auth/authenticator.ts', "void import('./dev')\n"],
  ])('rejects dynamic import from %s: %s', async (file, code) => {
    const [result] = await eslint.lintText(code, { filePath: path.join(backendDir, file) })
    expect(result.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toHaveLength(1)
  })

  it('allows the dynamic import from src/server.ts', async () => {
    const [result] = await eslint.lintText("void import('./auth/dev.ts')\n", {
      filePath: path.join(backendDir, 'src/server.ts'),
    })
    expect(result.messages.filter((m) => m.ruleId === 'no-restricted-syntax')).toHaveLength(0)
  })

  it('allows the import from src/server.ts', async () => {
    const code = "import { devAuthenticator } from './auth/dev.ts'\nvoid devAuthenticator\n"
    expect(await restrictedImportErrors(code, 'src/server.ts')).toHaveLength(0)
  })
})
