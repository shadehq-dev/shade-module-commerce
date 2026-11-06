import { testDatabase } from '@shadestack/plugin-sdk/test-database'
import { defineConfig } from 'vitest/config'

// The service tests run on SHADE's test Postgres server (its postgres-test container, started for them, or
// SHADE_TEST_DATABASE_URL), where they only make throwaway databases.
export default defineConfig({
  test: {
    // Its own module cache: Vitest's default sits at the workspace root, shared with the site and the plugins, and
    // every run clears it when the lockfile changes, so runs in parallel removed it under each other.
    fsModuleCachePath: 'node_modules/.vitest-cache',
    include: ['test/**/*.test.ts'],
    exclude: ['node_modules/**', 'dist/**'],
    hookTimeout: 30_000,
    testTimeout: 30_000,
    ...testDatabase()
  }
})
