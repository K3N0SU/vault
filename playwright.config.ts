import { defineConfig } from '@playwright/test';

const PORT = 3100;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: 'msedge',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
  projects: [
    { name: 'e2e', testIgnore: /screenshots\.spec\.ts/ },
    { name: 'screenshots', testMatch: /screenshots\.spec\.ts/ },
  ],
  webServer: {
    command: 'node --import tsx src/server/db/seed.ts && node --import tsx src/server/index.ts',
    url: `http://localhost:${PORT}/api/auth/csrf`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PORT: String(PORT), VAULT_DB: 'data/e2e.db', VAULT_RP_ID: 'localhost' },
  },
});
