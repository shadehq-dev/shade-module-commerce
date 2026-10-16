import { defineConfig } from 'vitest/config'

// The service tests need Postgres: SHADE_TEST_DATABASE_URL (the workspace's SHADE `.env` sets DATABASE_URL; any
// database the user may create databases in). Without it they are skipped.
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    hookTimeout: 30_000,
    testTimeout: 30_000
  }
})
