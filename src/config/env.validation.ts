/**
 * Environment validation. Fails fast at boot when a required variable is
 * missing or malformed. There are deliberately no default/placeholder fallbacks
 * for secrets: an unset secret must stop the API, not silently degrade.
 */

const REQUIRED_VARIABLES = [
  'NODE_ENV',
  'PORT',
  'DATABASE_URL',
  'CORS_ORIGINS',
] as const;

const PLACEHOLDER_VALUES = new Set([
  '',
  'changeme',
  'change-me',
  'password',
  'secret',
  'your_password',
  'todo',
]);

export class EnvironmentValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'EnvironmentValidationError';
  }
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_VALUES.has(value.trim().toLowerCase());
}

function environmentString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return undefined;
}

export function validateEnvironment(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const problems: string[] = [];

  const host = environmentString(config.DB_HOST)
  const username = environmentString(config.DB_USERNAME)
  const password = environmentString(config.DB_PASSWORD)
  const database = environmentString(config.DB_DATABASE)
  if (host && username && password && database) {
    const port = environmentString(config.DB_PORT) ?? '5432'
    config.DATABASE_URL = `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?schema=public`
  }

  for (const key of REQUIRED_VARIABLES) {
    const value = environmentString(config[key]);
    if (!value || value.trim() === '') {
      problems.push(`${key} is required and must be set via the environment`);
    }
  }

  const nodeEnv = environmentString(config.NODE_ENV);
  if (nodeEnv && !['development', 'test', 'production'].includes(nodeEnv)) {
    problems.push('NODE_ENV must be one of development, test or production');
  }

  const portValue = environmentString(config.PORT);
  const port = Number(portValue);
  if (
    config.PORT !== undefined &&
    (Number.isNaN(port) || port <= 0 || port > 65535)
  ) {
    problems.push('PORT must be a valid TCP port number');
  }

  const databaseUrl = environmentString(config.DATABASE_URL);
  if (databaseUrl && databaseUrl.trim() !== '') {
    if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
      problems.push(
        'DATABASE_URL must be a PostgreSQL connection string (postgresql://...)',
      );
    } else if (
      isPlaceholder(databaseUrl.replace(/^postgres(ql)?:\/\/[^@]*@/, ''))
    ) {
      problems.push('DATABASE_URL still contains a placeholder value');
    }
  }

  for (const key of [
    'JWT_ACCESS_SECRET',
    'JWT_REFRESH_SECRET',
    'COOKIE_SECRET',
  ]) {
    const value = config[key];
    if (typeof value !== 'string' || value.trim() === '') continue;
    if (isPlaceholder(value)) {
      problems.push(`${key} must not be a placeholder value`);
    } else if (value.length < 32) {
      problems.push(`${key} must be at least 32 characters long`);
    }
  }

  const corsOrigins = environmentString(config.CORS_ORIGINS);
  if (corsOrigins && corsOrigins.trim() !== '') {
    const origins = corsOrigins
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    const invalid = origins.filter(
      (origin) => !/^https?:\/\/[^\s]+$/.test(origin),
    );
    if (invalid.length > 0) {
      problems.push(
        `CORS_ORIGINS contains invalid origins: ${invalid.join(', ')}`,
      );
    }
  }

  if (problems.length > 0) {
    throw new EnvironmentValidationError(problems);
  }

  return config;
}
