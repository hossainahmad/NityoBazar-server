# NityoBazar Server

REST API for **NityoBazar**, a multi-store grocery marketplace for Bangladesh. Built with Express 5, TypeScript, Mongoose (MongoDB) and Zod, with cookie-based JWT authentication, role-based access control (customer, store manager, admin), catalogue and inventory management, cart/checkout/order flows, and payment/upload/email/OAuth integrations that fail explicitly when not configured.

The companion web client lives in its own repository (`NityoBazar-client`). This API serves the browser through the client's `/api/*` proxy so authentication cookies stay first-party.

## Tech stack

- Node.js 20.9+ (ESM), TypeScript 5.9
- Express 5, Helmet, CORS, express-rate-limit, Pino logging
- MongoDB / Mongoose (Atlas in production, `mongodb-memory-server` in tests and E2E)
- Zod validation, JWT access + refresh cookies, bcrypt password hashing
- Vitest + Supertest for integration tests, ESLint for linting

## Requirements

- Node.js `>=20.9.0` and npm
- MongoDB connection string (MongoDB Atlas or a local deployment) for `dev`/`start`
- No local MongoDB is required for `npm test` or the E2E launcher — both start a disposable in-memory MongoDB (`mongodb-memory-server`, pinned to 7.0.28).

## Getting started

```bash
npm install
cp .env.example .env   # then fill in the required values
npm run dev
```

The API listens on `http://localhost:4000` by default. Environment variables are validated at boot and the process exits fast with a clear message when required values are missing or malformed.

### Required environment values

| Variable | Notes |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string including a database name |
| `JWT_ACCESS_SECRET` | At least 32 characters, different from the refresh secret |
| `JWT_REFRESH_SECRET` | At least 32 characters |

Everything else has sensible local defaults; see `.env.example` for the full documented list (CORS/CSRF origins, rate limits, pricing, admin seeding).

### Optional integrations

When credentials are absent, the related endpoints answer with an explicit `503 ..._NOT_CONFIGURED` error rather than falling back to fake behaviour:

- **Google OAuth** — `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`
- **Cloudinary image uploads** — `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **Password-reset email** — `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`
- **SSLCommerz payments** — `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_IS_SANDBOX`
- **AI assistant (Phase 8)** — `GEMINI_API_KEY`, `GEMINI_MODEL`

## Scripts

Run from the repository root:

| Command | Description |
| --- | --- |
| `npm run dev` | Start the API in watch mode via `tsx` |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run the compiled server (`node dist/server.js`) |
| `npm run typecheck` | Type-check without emitting |
| `npm run lint` | Run ESLint over the repository |
| `npm test` | Run the Vitest integration suite (in-memory MongoDB) |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run seed:admin` | Create/promote the initial administrator from `ADMIN_*` env values |
| `npm run seed:catalogue` | Seed the demo catalogue (8 categories, 5 stores, 40 products) |

### E2E API launcher

`scripts/e2e-server.mjs` starts the **compiled** server (`npm run build` first) against a disposable in-memory MongoDB with the demo catalogue and an E2E store manager (`manager.e2e@nityobazar.test` / `Password1` on `shonali-bazar`). External integrations stay unconfigured.

```bash
npm run build
node scripts/e2e-server.mjs     # serves http://localhost:4000 until stopped
```

The client repository's Playwright suite expects this API on `:4000` (or can launch it automatically via `E2E_API_COMMAND`).

## Project structure

```text
src/
  app.ts, server.ts        Express app factory and HTTP entry point
  config/                  Environment validation, database and logger setup
  middleware/              Auth, RBAC, validation, error handling, rate limits
  modules/                 Feature modules (routes + service + model + schemas)
    admin/ auth/ carts/ categories/ health/ manager/ orders/
    payments/ products/ stores/ uploads/ users/
  seed/                    Admin and catalogue seeding scripts/services
  lib/                     Shared helpers (errors, passwords, tokens, slugs, etc.)
  types/                   Shared TypeScript declarations
scripts/e2e-server.mjs     Disposable E2E API launcher
tests/                     Vitest integration suites and helpers
```

## Testing notes

- `npm test` requires no external services; the global setup starts an in-memory MongoDB replica set and each test file resets the data it touches.
- Seed CLI tests spawn `tsx` from this repository's own `node_modules` and are safe to run offline once dependencies are installed.
- Real external credentials are not included; Google OAuth, Cloudinary, SMTP, SSLCommerz and Gemini paths are verified for their explicit not-configured responses, not against live providers.
