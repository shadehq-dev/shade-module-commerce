import { defineConfig } from 'vitest/config'

// The package's own tests: no database, no browser (a fake fetch and storage). The routes themselves are tested
// against the module in the module's tests (`test/contract/`).
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node'
  }
})
