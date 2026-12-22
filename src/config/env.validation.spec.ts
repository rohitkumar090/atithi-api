import { describe, expect, it } from 'vitest';
import { validateEnvironment } from './env.validation.js';

describe('environment validation', () => {
  it('builds a PostgreSQL URL from legacy local database fields', () => {
    const config = validateEnvironment({
      NODE_ENV: 'test',
      PORT: '3000',
      CORS_ORIGINS: 'http://localhost:5173',
      DATABASE_URL: 'postgresql://stale:stale@localhost:5432/old',
      DB_HOST: 'localhost',
      DB_PORT: '5432',
      DB_USERNAME: 'vms-user',
      DB_PASSWORD: 'local@#pass',
      DB_DATABASE: 'vms-test',
    });

    expect(config.DATABASE_URL).toBe(
      'postgresql://vms-user:local%40%23pass@localhost:5432/vms-test?schema=public',
    );
  });
});
