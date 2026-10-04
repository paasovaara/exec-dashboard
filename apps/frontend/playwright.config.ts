import { defineConfig, devices } from '@playwright/test'

// Dedicated port (not Vite's default 5173) so reuseExistingServer cannot attach to a
// developer's own `npm run dev`, which may run with local .env* files (Supabase on).
const PORT = 5180
const baseURL = `http://localhost:${PORT}`

export default defineConfig({
  testDir: './e2e',
  // Independent spec files can run in parallel; each test gets its own browser context.
  fullyParallel: true,
  // Fail CI if a stray test.only was committed.
  forbidOnly: !!process.env.CI,
  // Retry on CI only, to absorb flakiness (also what triggers the on-first-retry trace).
  retries: process.env.CI ? 2 : 0,
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    // Force localStorage mode so a developer's .env* files cannot turn Supabase on.
    env: { VITE_USE_SUPABASE: 'false' },
  },
})
