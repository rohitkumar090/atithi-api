# VMS API (Node.js + NestJS + TypeScript + Prisma)

API service for the VMS.

## Requirements

- Node.js 20+
- PostgreSQL 14+

## Setup

```bash
npm install
cp .env.example .env      # then fill in your own values
```

### Environment variables

`.env.example` contains only non-secret defaults and blank credential fields. No
credentials are committed to this repository and `.env` is git-ignored.

Required to boot (the API fails fast with a clear error if missing or malformed):

| Variable | Notes |
|---|---|
| `NODE_ENV` | `development`, `test` or `production` |
| `PORT` | TCP port for the HTTP server |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE` | PostgreSQL connection fields; API and Prisma build the URL internally |
| `CORS_ORIGINS` | Comma separated allowed frontend origins |

Also read from the environment when present: `API_PREFIX`, `LOG_LEVEL`,
`BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `ORGANIZATION_NAME`,
`STORAGE_*`, SMTP `MAIL_HOST`, `MAIL_PORT`, `MAIL_USERNAME`, `MAIL_PASSWORD`,
`MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`, `FRONTEND_URL`, and `CAMPUS_TIMEZONE`.

An explicit `DATABASE_URL` is supported only as a fallback for older deployments.

Secret values have no defaults: an unset or placeholder secret (e.g. `changeme`) is
rejected instead of silently used.

## Database workflow

Prisma 7 reads the connection URL from `prisma.config.ts`.

```bash
npm run prisma:validate   # validate the schema
npm run prisma:generate   # generate the client
npm run prisma:migrate    # create/apply a migration in development
npm run prisma:deploy     # apply migrations (staging/production)
npm run prisma:reset      # reset the local database
npm run prisma:studio     # browse data
npm run db:seed           # seed system roles, permissions, and bootstrap admin
```

The development seed creates the bootstrap account as `admin@admin.com` with the
requested development password `password` if that account does not exist. It never
resets an existing password. In production, set `BOOTSTRAP_ADMIN_EMAIL` and
`BOOTSTRAP_ADMIN_PASSWORD` explicitly before seeding. The account is named
“Super Admin”; its role has every Phase 1 permission and is protected from user
assignment or edits. System roles cannot be deleted.

New users are created as active accounts with a randomly generated temporary
password sent by configured SMTP. They must change it after their first sign-in.
If delivery fails, administrators can resend credentials while the user still
needs the first password change. Forgot-password links remain one-time and expire
after one hour.

The API currently provides authentication, user and role administration,
organization master data, audit history, and trash management.

## Run

```bash
npm run start:dev     # watch mode
npm run build && npm run start:prod
```

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness |
| GET | `/api/health/ready` | Readiness (checks PostgreSQL) |
| POST | `/api/v1/auth/login` | Sign in and create a secure HttpOnly session cookie |
| POST | `/api/v1/auth/refresh` | Rotate the session cookie |
| POST | `/api/v1/auth/logout` | Revoke the current session |
| POST | `/api/v1/auth/logout-all` | Revoke all sessions |
| POST | `/api/v1/auth/forgot-password` | Request a one-time reset link |
| POST | `/api/v1/auth/reset-password` | Use a reset link |
| GET | `/api/v1/auth/me` | Current user and permissions |
| GET/POST | `/api/v1/admin/users` | Search and create users |
| PATCH | `/api/v1/admin/users/:id` | Update a user |
| PUT | `/api/v1/admin/users/:id/roles` | Replace user role assignments |
| GET/POST | `/api/v1/admin/roles` | List and create roles |
| PUT | `/api/v1/admin/roles/:id/permissions` | Replace role permissions |
| GET | `/api/v1/admin/permissions` | List permission catalogue |

`/api/health/ready` returns `503` with `database: "down"` when PostgreSQL is not
reachable.

## Structure

```
src/
  common/    session authentication and permission guards
  config/    configuration.ts, env.validation.ts
  modules/   auth, email, users, roles-permissions
  prisma/    prisma.service.ts (driver adapter), prisma.module.ts
  health/    health.controller.ts, health.module.ts
  main.ts    bootstrap: validation pipe, CORS, prefix, shutdown hooks
prisma/
  schema.prisma
  seed.mjs
prisma.config.ts
```
