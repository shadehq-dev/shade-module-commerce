import { defineConfig } from 'drizzle-kit'

// Run from shade/ by scripts/plugins-db.mjs. The plugin's migrations live next to it, tracked in their own table.
try {
  process.loadEnvFile('../.env')
} catch {
  // No .env file: use the environment as it is.
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './plugins/commerce/server/commerce.sql.ts',
  out: './plugins/commerce/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  migrations: { table: '__drizzle_migrations_commerce' },
  strict: true
})
