import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      'no-empty': 'error',
    },
  },
  {
    // The dev sign-in stub may only be wired in by the local server entry (and its own tests).
    files: ['**/*.ts'],
    ignores: ['src/server.ts', 'src/auth/dev.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)auth/dev(\\.ts|\\.js)?$|^\\./dev(\\.ts|\\.js)?$',
              message: 'The dev sign-in module may only be imported by src/server.ts.',
            },
          ],
        },
      ],
      // Closes the dynamic-import gap: import('./auth/dev.ts') bypasses no-restricted-imports.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "ImportExpression[source.value=/(^|\\/)auth\\/dev(\\.ts|\\.js)?$|^\\.\\/dev(\\.ts|\\.js)?$/]",
          message: 'The dev sign-in module may only be imported by src/server.ts.',
        },
      ],
    },
  },
  {
    // Plain JS config files are not part of the TS project.
    files: ['**/*.js'],
    extends: [js.configs.recommended, tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
])
