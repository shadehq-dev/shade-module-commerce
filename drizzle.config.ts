import { defineConfig } from 'drizzle-kit'

// `pnpm db:generate` after changing server/commerce.sql.ts or its collections (`pnpm collections` first). The
// migrations ship in the package and run when the plugin is loaded, tracked in their own table. The database is the
// workspace's SHADE `.env` (DATABASE_URL).
try {
  process.loadEnvFile('../../shade/.env')
} catch {
  // No .env file: use the environment as it is.
}

export default defineConfig({
  dialect: 'postgresql',
  schema: ['./server/commerce.sql.ts', './server/collections.generated.sql.ts'],
  out: './migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  migrations: { table: '__drizzle_migrations_commerce' },
  strict: true
})
