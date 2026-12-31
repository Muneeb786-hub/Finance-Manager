# Development Guide

## Local Environment

1. Install Node.js 20+, npm 9+, and Docker.
2. Run `npm ci` and copy `.env.example` to `.env`. Use `npm install` only when changing dependencies, since it can rewrite `package-lock.json`.
3. Start PostgreSQL with `docker compose up -d`, then wait until `docker compose exec postgres pg_isready -h localhost -U postgres` reports that it is accepting connections. Migrating too early fails with `P1001`.
4. Apply the schema with `npx prisma migrate deploy` and seed with `npx prisma db seed`.
5. Run `npm run dev` and open `http://localhost:3004`.

The Docker connection is `postgresql://postgres:postgrespassword@localhost:5433/finance_manager?schema=public`.

The placeholder secrets in `.env.example` are enough for local use. Anywhere else, set `NEXTAUTH_SECRET` and `TWO_FACTOR_ENCRYPTION_KEY` to separate values from `openssl rand -base64 32`. Changing the encryption key later makes existing 2FA secrets unreadable.

The seed creates the demo user, categories and four accounts, and is safe to run again. It adds no transactions, budgets or goals; **Reset Demo Workspace** does that (see [Demo Walkthrough](#demo-walkthrough)).

### Port and Container Conflicts

`docker-compose.yml` fixes the container name `finance-manager-db` and host port `5433`, so only one checkout can use it at a time. The data lives in a Docker volume that `docker compose down` keeps and `docker compose down -v` deletes.

To run a second copy, start a separate database as shown under [Database and Browser Tests](#database-and-browser-tests) and point `DATABASE_URL` in `.env` at it. If port 3004 is taken, set `NEXTAUTH_URL` in `.env` to the new address and pass the port:

```bash
npm run dev -- -p 3005
```

## Quality Commands

- `npm run lint`: ESLint checks with zero warnings allowed
- `npx tsc --noEmit`: strict TypeScript checking
- `npm test`: unit tests plus non-database lifecycle tests
- `npm run test:integration`: PostgreSQL-backed ownership, precision, concurrency, export, and wipe checks
- `npm run test:e2e`: Chromium portfolio journey
- `npm run build`: production compilation

### Database and Browser Tests

Integration and E2E tests write to the database in `DATABASE_URL`. Use a disposable one so they stay out of your development data. CI does the same with PostgreSQL 16.

```bash
docker run -d --name finance-manager-test-db -e POSTGRES_PASSWORD=postgrespassword -e POSTGRES_DB=finance_manager_test -p 127.0.0.1:5434:5432 postgres:16-alpine
until docker exec finance-manager-test-db pg_isready -h localhost -U postgres; do sleep 1; done
export DATABASE_URL="postgresql://postgres:postgrespassword@localhost:5434/finance_manager_test?schema=public"
npx prisma migrate deploy
npm run test:integration
```

The exported `DATABASE_URL` overrides `.env` for that terminal only. `test:integration` sets `RUN_DATABASE_TESTS=true` itself.

Playwright reuses any server already listening on port 3004, along with that server's database, so stop `npm run dev` first. Then, in the same terminal:

```bash
npx playwright install chromium
npm run build
npm run start
```

Leave that running and run `npm run test:e2e` in a second terminal. Without a running server Playwright starts `npm run dev`, but on a slow or busy machine the first compile of `/dashboard` can outlast the test's 15-second limit.

Stop the server, then remove the test database and its data:

```bash
docker rm -f -v finance-manager-test-db
```

## Demo Walkthrough

1. Sign in with the seeded account, `demo@example.com` / `password123`.
2. Under Settings → Data & Privacy, choose **Reset Demo Workspace** and accept the confirmation. This replaces the account's financial records with a three-month sample.
3. Review Dashboard and Analytics.
4. On the Dashboard, open **Demo SMS Sync**, simulate a fictional charge, close the dialog, and choose **Add to Expenses** in the banner.
5. On Transactions, choose **Import CSV** and preview a file. The required headers are `date,type,amount,category,description`.
6. Back under Settings → Data & Privacy, choose **Download Backup** for the versioned JSON export.
