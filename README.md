# NityoBazar Server

REST API for **NityoBazar**, a multi-store grocery marketplace for Bangladesh. Built with Express 5, TypeScript, Mongoose (MongoDB) and Zod, with cookie-based JWT authentication, role-based access control (customer, store manager, admin), catalogue and inventory management, cart/checkout/order flows, full administrator tooling, a catalogue-grounded Gemini shopping assistant, and payment/upload/email/OAuth integrations that fail explicitly when not configured.

- **Repository:** https://github.com/hossainahmad/NityoBazar-server
- **Companion client:** https://github.com/hossainahmad/NityoBazar-client
- **Live API:** https://nityobazar-server.vercel.app
- **Live client:** https://nityobazar-client.vercel.app
- **Local URL:** http://localhost:4000 (health check: `/api/health`)

## Purpose

NityoBazar connects neighbourhood grocery stores with customers in one marketplace. This repository provides the API and data layer behind the web client: secure accounts and sessions, the public catalogue, customer carts and orders, payment integration boundaries, store-manager inventory/order tools, administrator overview/analytics, store/category management, a transaction ledger and manager approval workflows, plus a shopping assistant grounded in the live catalogue. The browser reaches this API through the client's same-origin `/api/*` proxy so authentication cookies stay first-party.

## Key features

- **Authentication and security:** cookie-based JWT access + refresh tokens with rotation, bcrypt password hashing, Google OAuth sign-in boundary, RBAC for customers/managers/admins, origin checks, rate limiting, Helmet headers, Zod request validation and centralized error handling.
- **Public catalogue:** categories, stores and products APIs with search, filtering, sorting and pagination; deterministic demo catalogue seeding.
- **Customer shopping flow:** profile management, cart operations, checkout, order creation/history/details, Stripe Checkout initiation, signed webhook settlement and payment retry/status handling.
- **Store manager workspace:** assigned store profile, product creation/editing, inventory updates and order lifecycle management scoped to the manager's store.
- **Admin tools:** admin-only platform overview and 7–90 day analytics, manager listing/search and approval/activation/deactivation, store CRUD with active-manager assignment, category CRUD, a searchable/filterable transaction ledger and a role- and folder-restricted Cloudinary image upload endpoint. Deletes are dependency-safe: stores with products/orders and categories with products return `409` conflicts instead of orphaning data.
- **Shopping assistant:** authenticated `POST /api/ai/chat` and `GET /api/ai/conversations` endpoints backed by Google Gemini through the server-only `@google/genai` SDK. Catalogue retrieval is limited to active, in-stock products in active categories and stores; a strict prompt forbids inventing prices/stock and asks for JSON `{reply, productIds}`, and the server re-resolves referenced product IDs from the database (max 6, deduplicated) before returning real product cards. Per-user history is stored in `AiConversation` (latest 40 messages, 10 used as model context) with a UTC-day message limit and an IP rate limit; missing keys, timeouts, empty responses and upstream errors return distinct explicit error codes.
- **Seeding and bootstrap:** idempotent admin seed and demo catalogue seed services with CLI entry points.
- **Explicit integration boundaries:** Google OAuth, Cloudinary uploads, password-reset email (SMTP), Stripe payments and Gemini AI return clear `503 ..._NOT_CONFIGURED` responses when credentials are absent instead of faking behaviour.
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
| `stripe` | `^23.4.0` | Stripe Checkout sessions and signature-verified webhooks |
| `@google/genai` | `^3.12.0` | Server-only Google Gemini client for the shopping assistant |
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
cp .env.example .env.local   # or .env; then fill in the required values
npm run dev
```

The API listens on `http://localhost:4000` by default. It loads `.env.local` first and falls back to `.env`; variables already provided by the shell or deployment environment take precedence. Environment variables are validated at boot and the process exits fast with a clear message when required values are missing or malformed.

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
- **Stripe Checkout payments** — `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are both required. Register `POST /api/payments/stripe/webhook` in Stripe and subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed` and `checkout.session.expired`. Checkout success redirects are informational only; the signed webhook verifies the session, amount and BDT currency before marking an order paid. Keep both values on the API server only.
- **AI assistant (Phase 8)** — `GEMINI_API_KEY` (required to enable chat), `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `AI_DAILY_MESSAGE_LIMIT` (default `30` messages per user per UTC day) and `AI_RATE_LIMIT_MAX` (default `20` chat requests per IP per rate-limit window). Without a key, `GET /api/ai/conversations` still works and `POST /api/ai/chat` returns `503 AI_NOT_CONFIGURED`.

## Deployment (Vercel)

The API deploys as a single Vercel Function with zero configuration: Vercel detects the default Express export in `src/app.ts` and routes every path to it. On serverless instances the default app connects to MongoDB lazily on the first request, shares one in-flight Mongoose connection across concurrent cold-start requests, and returns an explicit `503 SERVICE_UNAVAILABLE` envelope if the connection fails. The long-running Node entry (`src/server.ts`, used by `npm run dev` and `npm run start`) is unchanged.

Set these environment variables in the Vercel project's Production environment before deploying:

| Variable | Value |
| --- | --- |
| `MONGODB_URI` | Production MongoDB connection string; MongoDB Atlas network access must allow Vercel requests |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | Two different random secrets of at least 32 characters each |
| `NODE_ENV` | `production` |
| `CLIENT_ORIGIN` | Deployed client origin: `https://nityobazar-client.vercel.app` |
| `API_PUBLIC_URL` | Deployed API origin: `https://nityobazar-server.vercel.app` |
| `GOOGLE_CALLBACK_URL` | `https://nityobazar-client.vercel.app/api/auth/google/callback` when Google OAuth is configured |

Optional integrations (`GEMINI_API_KEY`, Google OAuth, Cloudinary, SMTP and Stripe) can stay unset; their endpoints keep returning explicit `503 ..._NOT_CONFIGURED` responses. After the first deployment, seed from a machine with the production `MONGODB_URI` set: `npm run seed:catalogue` (demo catalogue) and `ADMIN_NAME=... ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run seed:admin` (first administrator). Verify `GET https://nityobazar-server.vercel.app/api/health` returns `200` with `database: "connected"`. Rate limiting uses in-memory stores, so on serverless it applies per warm function instance.

## Admin workspace API (Phase 7)

All routes below require an authenticated administrator (`requireAuth` + `requireRole("admin")`); customers and managers receive `403 FORBIDDEN`.

| Method & path | Purpose |
| --- | --- |
| `GET /api/admin/overview` | Platform counts (customers, managers, stores, categories, products, stock alerts, orders, revenue, transactions) and the 5 most recent orders |
| `GET /api/admin/analytics?days=7\|14\|30` | `days` in `7..90` (default 14): daily sales/order series, orders by status, top stores and top products by delivered revenue |
| `GET /api/admin/managers` | Paginated manager search/status filter (also `PATCH /api/admin/managers/:id/status` with `{status: "active" \| "inactive"}`) |
| `GET/POST /api/admin/stores`, `GET/PATCH/DELETE /api/admin/stores/:id` | Store management with search/status filter, `managerId` assignment and `productCount`/`activeProductCount`/`orderCount` |
| `GET/POST /api/admin/categories`, `GET/PATCH/DELETE /api/admin/categories/:id` | Category management with slug, icon, sort order, active flag and `productCount` |
| `GET /api/admin/transactions` | Paginated ledger with `search` (transaction/order/checkout/provider/customer name/email), `status`, `method` and `page`/`limit` filters |

Mutation rules and error codes:

- Store create/update accepts `name`, `slug`, `description`, `logoUrl`, `coverUrl`, `address`, `phone`, `openingHours`, `isActive` and nullable `managerId`. A missing manager returns `404 MANAGER_NOT_FOUND`, an inactive/pending manager `409 MANAGER_NOT_ACTIVE`, and a manager already assigned to another store `409 MANAGER_ALREADY_ASSIGNED`. A store may only have one manager and a manager only one store.
- Store slugs and category slugs are unique (`409 SLUG_TAKEN`); lowercase letters, numbers and single hyphens only.
- `DELETE /api/admin/stores/:id` returns `409 STORE_HAS_DEPENDENCIES` when products or orders reference the store; `DELETE /api/admin/categories/:id` returns `409 CATEGORY_HAS_PRODUCTS` when products reference the category. Missing records return `404 STORE_NOT_FOUND` / `404 CATEGORY_NOT_FOUND`.

## Shopping assistant API (Phase 8)

| Method & path | Purpose |
| --- | --- |
| `POST /api/ai/chat` | Send `{message}` (1–1,000 chars, trimmed) with optional `history` (up to 20 `{role: "user" \| "assistant", content}` messages of 1–1,000 chars). Requires authentication and passes the IP AI rate limit after auth. |
| `GET /api/ai/conversations` | Returns the caller's single stored conversation (with product cards re-resolved from the live catalogue) and today's `usage: {date, used, limit, remaining}`. |

How chat is grounded and persisted:

- The server loads only active products with stock greater than zero whose store and category are both active, ranks them against the message (up to 30 products in the prompt) and sends a strict system instruction that forbids invented products, prices, stock, stores or policies and requires JSON `{"reply": string, "productIds": string[]}`.
- The Gemini call uses `@google/genai` server-side with `GEMINI_API_KEY`, JSON response mode, temperature `0.2` and a 15-second timeout. The key never reaches the client.
- Returned `productIds` are re-resolved against the live available catalogue, deduplicated and capped at 6; unknown, inactive, out-of-stock or out-of-store IDs are dropped. Non-JSON model text is accepted as the reply with no product cards.
- Each user has one `AiConversation` storing the latest 40 messages plus a UTC-day counter. Stored history is preferred after the first turn; a `history` array is used only when no conversation exists yet.
- Responses are `{reply, productIds, products, usage}` for chat and `{conversations, usage}` for history.

Error codes:

| Status | Code | Meaning |
| --- | --- | --- |
| `503` | `AI_NOT_CONFIGURED` | `GEMINI_API_KEY` is not set |
| `429` | `AI_DAILY_LIMIT_REACHED` | User reached `AI_DAILY_MESSAGE_LIMIT` for the current UTC day |
| `429` | rate-limit response | IP exceeded `AI_RATE_LIMIT_MAX` in the rate-limit window |
| `504` | `AI_TIMEOUT` | Gemini did not answer within 15 seconds |
| `502` | `AI_UPSTREAM_ERROR` | Gemini request failed |
| `502` | `AI_EMPTY_RESPONSE` | Gemini returned an empty answer |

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

`scripts/e2e-server.mjs` starts the **compiled** server (`npm run build` first) against a disposable in-memory MongoDB with the demo catalogue, an E2E store manager (`manager.e2e@nityobazar.test` / `Password1` on `shonali-bazar`) and an E2E administrator (`admin.e2e@nityobazar.test` / `Password1`). External integrations stay unconfigured, including the Gemini assistant (`GEMINI_API_KEY` is blank so the suite verifies `503 AI_NOT_CONFIGURED` and the client's explicit error state); `AI_RATE_LIMIT_MAX` is raised so functional checks are not throttled. These fixed credentials exist only in the disposable E2E database; production admins are created with `npm run seed:admin` from `ADMIN_*` env values.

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
    admin/ ai/ auth/ carts/ categories/ health/ manager/ orders/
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
- Real external credentials are not included; Google OAuth, Cloudinary, SMTP and Gemini paths are verified for their explicit not-configured responses, not against live providers.
- AI behaviour is tested through the injectable `AiChatClient` / `GeminiTransport` seams (`createApp({ aiChatClient })` and `createGeminiChatClient({ transport })`) with a deterministic fake covering grounded product resolution, filtering of inactive/out-of-stock products, JSON and non-JSON replies, daily limits, history, timeouts, upstream errors and the explicit `503 AI_NOT_CONFIGURED` path when no key is set.
