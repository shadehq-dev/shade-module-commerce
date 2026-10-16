import { testDatabase } from '@shadecms/plugin-sdk/test-database'
import { defineConfig } from 'vitest/config'

// The service tests run on SHADE's test Postgres server (its postgres-test container, started for them, or
// SHADE_TEST_DATABASE_URL), where they only make throwaway databases.
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    hookTimeout: 30_000,
    testTimeout: 30_000,
    ...testDatabase()
  }
})
