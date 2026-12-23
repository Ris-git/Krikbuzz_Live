# Krikbuzz Live

A mobile-first cricket match centre with a continuous demo match, ball replay, predictions, fan chat, and match-data Q&A.

## Current status

- Product/docs, standalone mockup, work log page, PostgreSQL schema, API/server, and responsive client are written.
- Dependencies installed and JavaScript syntax checks passed. Integrated runtime behavior remains unverified because the local Docker daemon is unavailable. See [`done.html`](done.html) for completed and pending work.
- Redis scaling, push notifications, offline PWA support, voice questions, and innings summaries are not implemented.

## Run locally

Requirements: Node.js 22.9+, npm, and Docker Compose.

```sh
npm install
cp .env.example .env
```

Edit `.env`: set a unique `JWT_SECRET` and `ADMIN_PASSWORD`. Then start PostgreSQL and the app:

```sh
docker compose up -d
npm run dev
```

Open <http://localhost:3000>. The app creates tables and the `demo` match at startup. The demo simulator stores a delivery every 2.5 seconds. The admin login uses the `ADMIN_EMAIL` and `ADMIN_PASSWORD` values from `.env`; fan accounts can be created in the UI.

## Environment

See [`.env.example`](.env.example). `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL` are optional OpenAI-compatible chat completions settings. Without them, deterministic commentary and a small moderation fallback are used, and unsupported Ask the Match questions are refused.

## API

The required endpoints and payloads are documented in [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md). The health endpoint is `GET /api/health`; WebSocket connection is `/ws?matchId=demo&since=<seq>`.

## Documentation

- [Product and requirements](docs/PRODUCT.md)
- [User flows and wireframe](docs/USER_FLOWS.md), [visual wireframe](docs/WIREFRAMES.md)
- [Static mockup](docs/mockup.html)
- [Technical design](docs/TECHNICAL_DESIGN.md), [database schema](docs/DATABASE_SCHEMA.md)
- [Architecture](ARCHITECTURE.md)
- [Progress log](done.html)

## Demo credentials

There is no hard-coded login. On first run, the server creates the admin using the environment values. Fans can sign up through the interface. Replace example credentials before exposing the service publicly.

## AI usage log

- Ball commentary: optional provider sees the current delivery fields only; deterministic commentary is stored first and the feed is never held for the model.
- Ask the match: supported facts are queried from PostgreSQL. The configured model receives a small retrieved fact set and an instruction to refuse unsupported facts.
- Chat moderation: an optional model checks each message; a local abusive-word fallback is active without a provider.

## Verification log

`npm install`: passed with zero reported vulnerabilities. `node --check` passed for the server, browser client, DB initializer, and contract test. `npm test`: passed. The local PostgreSQL container is healthy; health, match list, ordered ball history, signup/login, prediction uniqueness, moderation rejection, fan/admin role enforcement, leaderboard, Ask the Match, admin simulation, WebSocket replay, and browser connection checks passed. Provider-backed AI and the 50-client one-second fan-out target are not verified yet.
