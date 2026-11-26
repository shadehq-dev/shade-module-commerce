import { defineConfig } from 'vitest/config'

// The package's own tests: no database, no browser (a fake fetch and storage). The routes themselves are tested
// against the plugin in the plugin's tests (`test/contract/`).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node'
  }
})
