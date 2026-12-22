import { defineConfig } from 'vitest/config'
import 'dotenv/config'

const databaseUrl =
  process.env.DB_HOST && process.env.DB_USERNAME && process.env.DB_PASSWORD && process.env.DB_DATABASE
    ? `postgresql://${encodeURIComponent(process.env.DB_USERNAME)}:${encodeURIComponent(process.env.DB_PASSWORD)}@${process.env.DB_HOST}:${process.env.DB_PORT ?? '5432'}/${encodeURIComponent(process.env.DB_DATABASE)}?schema=public`
    : process.env.DATABASE_URL

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // The e2e suite talks to the local PostgreSQL database from .env and cleans
    // up the records it creates.
    env: {
      NODE_ENV: 'test',
      PORT: '3001',
      CORS_ORIGINS: 'http://localhost:5173',
      DATABASE_URL: databaseUrl ?? 'postgresql://localhost:5432/vms_test?schema=public',
    },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
})
