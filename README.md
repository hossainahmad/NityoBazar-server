# NityoBazar Server

REST API for **NityoBazar**, a multi-store grocery marketplace for Bangladesh. Built with Express 5, TypeScript, Mongoose (MongoDB) and Zod, with cookie-based JWT authentication, role-based access control (customer, store manager, admin), catalogue and inventory management, cart/checkout/order flows, and payment/upload/email/OAuth integrations that fail explicitly when not configured.

- **Repository:** https://github.com/hossainahmad/NityoBazar-server
- **Companion client:** https://github.com/hossainahmad/NityoBazar-client
- **Live URL:** _Not deployed yet — add the production API URL here after deployment._
- **Local URL:** http://localhost:4000 (health check: `/api/health`)

## Purpose

NityoBazar connects neighbourhood grocery stores with customers in one marketplace. This repository provides the API and data layer behind the web client: secure accounts and sessions, the public catalogue, customer carts and orders, payment integration boundaries, store-manager inventory/order tools and admin approval workflows. The browser reaches this API through the client's same-origin `/api/*` proxy so authentication cookies stay first-party.

## Key features

- **Authentication and security:** cookie-based JWT access + refresh tokens with rotation, bcrypt password hashing, Google OAuth sign-in boundary, RBAC for customers/managers/admins, origin checks, rate limiting, Helmet headers, Zod request validation and centralized error handling.
- **Public catalogue:** categories, stores and products APIs with search, filtering, sorting and pagination; deterministic demo catalogue seeding.
- **Customer shopping flow:** profile management, cart operations, checkout, order creation/history/details, payment initiation and callback handling.
- **Store manager workspace:** assigned store profile, product creation/editing, inventory updates and order lifecycle management scoped to the manager's store.
- **Admin tools:** admin-only manager listing/search, approval/activation and deactivation of manager accounts, plus a role- and folder-restricted Cloudinary image upload endpoint.
- **Seeding and bootstrap:** idempotent admin seed and demo catalogue seed services with CLI entry points.
- **Explicit integration boundaries:** Google OAuth, Cloudinary uploads, password-reset email (SMTP), SSLCommerz payments and Gemini AI return clear `503 ..._NOT_CONFIGURED` responses when credentials are absent instead of faking behaviour.
- **Observability and config:** fail-fast validated environment configuration, structured Pino logging, MongoDB connection lifecycle and health/readiness endpoint.
- **Testing:** Vitest + Supertest integration suite against a disposable in-memory MongoDB replica set, seed CLI tests, and a compiled-server E2E launcher.

## Tech stack

- Node.js 20.9+ (ESM), TypeScript 5.9
- Express 5, Helmet, CORS, express-rate-limit, Pino logging
- MongoDB / Mongoose (Atlas in production, `mongodb-memory-server` in tests and E2E)
- Zod validation, JWT access + refresh cookies, bcrypt password hashing
- Vitest + Supertest for integration tests, ESLint for linting

## npm packages used

### Runtime dependencies

| Package | Version | Purpose |
| --- | --- | --- |
| `express` | `^5.3.0` | HTTP server and routing |
| `mongoose` | `^9.13.6` | MongoDB schemas, models and queries |
| `zod` | `^4.6.7` | Environment and request validation |
| `jsonwebtoken` | `^9.0.3` | Access and refresh token signing/verification |
| `bcryptjs` | `^3.0.3` | Password hashing |
| `cookie-parser` | `^1.4.7` | Cookie parsing for auth/session cookies |
| `cors` | `^2.8.6` | Cross-origin request policy |
| `helmet` | `^9.0.0` | HTTP security headers |
| `express-rate-limit` | `^8.7.6` | API, auth and upload rate limiting |
| `pino` | `^10.4.0` | Structured application logging |
| `pino-http` | `^11.0.0` | HTTP request logging middleware |
| `google-auth-library` | `^11.4.1` | Google OAuth token verification |
| `cloudinary` | `^2.12.1` | Product/store/profile image hosting integration |
| `nodemailer` | `^11.4.1` | Password-reset email delivery |
| `multer` | `^2.5.0` | Multipart image upload handling |
| `dotenv` | `^18.0.10` | Loading environment variables from `.env` |

### Development dependencies

| Package | Version | Purpose |
| --- | --- | --- |
| `typescript` | `~5.9.3` | Type checking and compilation |
| `tsx` | `^4.23.16` | TypeScript dev runner for scripts and watch mode |
| `eslint` | `^10.17.0` | Linting |
| `@eslint/js` | `^10.0.1` | ESLint recommended JavaScript config |
| `typescript-eslint` | `^8.77.0` | TypeScript ESLint integration |
| `vitest` | `^5.1.2` | Test runner |
| `supertest` | `^7.3.2` | HTTP integration testing |
| `@types/supertest` | `^7.2.1` | Supertest type definitions |
| `mongodb-memory-server` | `^12.1.0` | Disposable in-memory MongoDB for tests and E2E |
| `@types/node` | `^24.19.5` | Node.js type definitions |
| `@types/express` | `^5.0.6` | Express type definitions |
| `@types/multer` | `^2.3.0` | Multer type definitions |
| `@types/nodemailer` | `^8.0.2` | Nodemailer type definitions |
| `@types/cookie-parser` | `^1.4.10` | Cookie parser type definitions |
| `@types/cors` | `^2.8.19` | CORS type definitions |
| `@types/jsonwebtoken` | `^9.0.10` | JSON Web Token type definitions |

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

### Creating the administrator account

Administrators are never created by public registration. To create or update the initial admin account, set these values in your local `.env` (never commit it) and run `npm run seed:admin`:

| Variable | Notes |
| --- | --- |
| `ADMIN_NAME` | Display name (2-80 characters; defaults to `Platform Administrator`) |
| `ADMIN_EMAIL` | Login email; must not already belong to a non-admin account |
| `ADMIN_PASSWORD` | 6-72 characters with at least one uppercase and one lowercase letter |

The seed is idempotent: re-running it updates the name/password, reactivates the account and revokes existing admin sessions when credentials change. Sign in at the client's `/login` page and the admin is taken to `/admin`.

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

`scripts/e2e-server.mjs` starts the **compiled** server (`npm run build` first) against a disposable in-memory MongoDB with the demo catalogue, an E2E store manager (`manager.e2e@nityobazar.test` / `Password1` on `shonali-bazar`) and an E2E administrator (`admin.e2e@nityobazar.test` / `Password1`). External integrations stay unconfigured. These fixed credentials exist only in the disposable E2E database; production admins are created with `npm run seed:admin` from `ADMIN_*` env values.

```bash
npm run build
node scripts/e2e-server.mjs     # serves http://localhost:4000 until stopped
```

For a zero-config local demo, run this launcher and open the client at `http://localhost:3000/login`, then sign in with the E2E admin or manager credentials above. The client repository's Playwright suite expects this API on `:4000` (or can launch it automatically via `E2E_API_COMMAND`).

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
