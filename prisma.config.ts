import 'dotenv/config';
import { defineConfig } from 'prisma/config';

const databaseUrl =
  process.env.DB_HOST && process.env.DB_USERNAME && process.env.DB_PASSWORD && process.env.DB_DATABASE
    ? `postgresql://${encodeURIComponent(process.env.DB_USERNAME)}:${encodeURIComponent(process.env.DB_PASSWORD)}@${process.env.DB_HOST}:${process.env.DB_PORT ?? '5432'}/${encodeURIComponent(process.env.DB_DATABASE)}?schema=public`
    : process.env.DATABASE_URL

/**
 * Prisma 7 configuration. Prefer individual DB_* fields, with DATABASE_URL
 * retained as a fallback for older deployments.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'node prisma/seed.mjs',
  },
  datasource: {
    url: databaseUrl ?? '',
  },
});
