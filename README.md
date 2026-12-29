# Krikbuzz Live

**Real-time, mobile-first cricket match centre built for low-latency fan experiences, lossless reconnect replay, grounded AI, and interactive over predictions.**

**Live Demo:** [https://krikbuzz-live-rfd4.onrender.com](https://krikbuzz-live-rfd4.onrender.com)

Every delivery is persisted with a monotonic sequence number before fan-out, streamed over WebSockets to connected fans in milliseconds, enriched asynchronously with AI commentary, and capped at each innings' end with an AI-generated summary and three highlights.

---

## Highlights

- **Real-time updates** — Every ball streams over WebSockets in milliseconds (verified: **50 clients**, **3 ms** spread).
- **No missed balls** — Reconnecting fans send their last `seq` and receive missed balls in order before live updates.
- **Always-live demo match** — Simulates India vs Australia continuously (20 overs or 10 wickets per innings) with monotonic `seq`.
- **Over predictions & leaderboard** — Predict `0-5`, `6-10`, or `11+` before an over starts; scored `10` exact / `3` adjacent.
- **Moderated fan chat** — Live per-match chat with rate limiting (`5 msgs / 10 s`) and AI abuse filtering (`422`).
- **Grounded AI** — Non-blocking ball commentary, 3-highlight innings summaries, and data-only **Ask the match** Q&A (with safe fallbacks).
- **Auth & roles** — `scrypt` + JWT Bearer auth with server-enforced `fan` and `admin` permissions.
- **Mobile-first UI** — Collapsible feed, live innings summary, floating **Ask the match** bar, and accessible keyboard/screen-reader support.

---

## Architecture

```mermaid
flowchart LR
  Client["Mobile-first Web Client<br/>(HTML / CSS / JS)"] -->|REST + Bearer JWT| API["Express 5 API"]
  Client <-->|"WebSocket<br/>/ws?matchId=...&since=..."| Hub["ws Hub<br/>(Replay + Live Buffer)"]
  Sim["Demo Simulator<br/>(2.5s / ball, monotonic seq)"] -->|Commit first, then publish| DB[("PostgreSQL 16")]
  Sim --> Hub
  API --> DB
  Hub --> DB
  API -->|"Async, guarded<br/>+ fallback"| LLM["OpenAI-compatible LLM<br/>(e.g. OpenRouter)"]
```

### Engineering walkthrough notes

| Topic | Answer |
| --- | --- |
| **Reconnect replay** | Client sends `since=<lastSeq>`. The hub buffers live events, streams missed balls (`seq > since`) from Postgres, deduplicates by `seq`, then switches to live. |
| **No AI hallucinations** | Commentary only sees the current delivery. **Ask the match** queries Postgres first and rejects unsupported questions. LLM outputs are accepted only if every number matches the DB facts. |
| **At 100,000 fans** | Single-node WS broadcast, in-memory rate limiting, and DB connections bottleneck first. Fix with Redis pub/sub, a Redis rate limiter, PgBouncer, read caching, and one simulator worker. |

---

## Tech Stack

| Layer        | Technology                                                                           |
| ------------ | ------------------------------------------------------------------------------------ |
| **Backend**  | Node.js 22.9+ (ESM), Express 5, `ws`                                                 |
| **Database** | PostgreSQL 16 (Docker Compose) via `pg`                                              |
| **Frontend** | Vanilla HTML5, CSS3 (custom tokens), ES Modules (zero build step)                    |
| **AI**       | OpenAI-compatible Chat Completions (verified with OpenRouter `openrouter/free`)      |
| **Auth**     | `node:crypto` (`scrypt` + HS256 JWT + `timingSafeEqual`)                             |
| **Testing**  | Built-in `node:test` + `node:assert/strict` (unit + integration + 50-client WS load) |

---

## Quick Start

**Prerequisites:** Node.js `22.9+`, npm, and Docker (for PostgreSQL).

```sh
git clone https://github.com/Ris-git/Krikbuzz_Live.git
cd Krikbuzz_Live
npm install
cp .env.example .env
```

Edit `.env` with a strong `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Optionally add your LLM credentials (works without them using deterministic fallbacks).

```sh
docker compose up -d
npm start
```

Open **<http://localhost:3000>**. On startup, the server automatically applies [`db/schema.sql`](db/schema.sql), seeds the `demo` match (`India vs Australia`), bootstraps the admin account from `.env`, and starts the live ball simulator.

For auto-reload during development:

```sh
npm run dev
```

---

## Environment Variables

| Variable                | Required | Default / Example                                      | Purpose                                   |
| ----------------------- | -------- | ------------------------------------------------------ | ----------------------------------------- |
| `PORT`                  | No       | `3000`                                                 | HTTP and WebSocket port                   |
| `DATABASE_URL`          | No       | `postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz` | PostgreSQL connection string              |
| `JWT_SECRET`            | Yes      | _(generate random string)_                             | HMAC secret for signing Bearer JWTs       |
| `ADMIN_EMAIL`           | Yes      | `admin@krikbuzz.local`                                 | Bootstrapped admin email                  |
| `ADMIN_PASSWORD`        | Yes      | _(strong password)_                                    | Bootstrapped admin password               |
| `ADMIN_NAME`            | No       | `Krikbuzz Admin`                                       | Display name for admin user               |
| `INNINGS_OVERS`         | No       | `20`                                                   | Legal overs per innings before transition |
| `SIMULATOR_INTERVAL_MS` | No       | `2500`                                                 | Simulator cadence (`1000`–`3000` ms)      |
| `AI_BASE_URL`           | No       | `https://openrouter.ai/api/v1`                         | OpenAI-compatible base URL                |
| `AI_API_KEY`            | No       | _(empty = fallback mode)_                              | Provider API key (never commit `.env`)    |
| `AI_MODEL`              | No       | `openrouter/free`                                      | Chat completions model ID                 |

> **OpenRouter latency note:** When `AI_BASE_URL` targets `openrouter.ai`, the server automatically sends `reasoning: { enabled: false }` and caps `max_tokens` so free-tier reasoning models respond quickly for live chat moderation and commentary.

---

## API Contract

| Method | Endpoint                                       | Auth   | Description                                                                                                 |
| ------ | ---------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/health`                                  | Public | Returns `{ "status": "ok" }` (`503` if DB unreachable)                                                      |
| `POST` | `/api/auth/signup`                             | Public | `{ email, password, name }` → `201 { token, user }` (role: `fan`)                                           |
| `POST` | `/api/auth/login`                              | Public | `{ email, password }` → `200 { token, user }`                                                               |
| `GET`  | `/api/auth/me`                                 | Bearer | Returns the authenticated user                                                                              |
| `GET`  | `/api/matches`                                 | Public | Match list with latest innings score, `battingTeam`, `overs`, `runRate`, `maxOvers`, and `seq`              |
| `GET`  | `/api/matches/:id/balls?since=<seq>&limit=<n>` | Public | Ordered deliveries with `seq > since` (`limit` default `5000`, max `50000`)                                 |
| `GET`  | `/api/matches/:id/summaries`                   | Public | Completed innings summaries with 3 grounded highlights                                                      |
| `POST` | `/api/matches/:id/predictions`                 | Bearer | `{ innings, over, bucket }` (`0-5` \| `6-10` \| `11+`); locked once over starts (`409`)                     |
| `GET`  | `/api/matches/:id/leaderboard`                 | Public | Ranked fan scores (`10` exact / `3` adjacent)                                                               |
| `GET`  | `/api/matches/:id/chat`                        | Public | Latest 50 chat messages for the match                                                                       |
| `POST` | `/api/matches/:id/chat`                        | Bearer | `{ text }`; rate-limited (`429`) and moderated (`422`)                                                      |
| `POST` | `/api/matches/:id/ask`                         | Public | `{ question }` → `{ answer }` grounded in stored DB facts                                                   |
| `POST` | `/api/matches/:id/simulate`                    | Admin  | Manually advances one delivery (`403` for non-admin)                                                        |
| `WS`   | `/ws?matchId=<id>&since=<seq>`                 | Public | Replays missed balls in order, then streams `ball`, `commentary`, `chat`, and `innings_summary` JSON events |

---

## Testing & Verification

Run the full syntax and automated test suite:

```sh
npm test
```

Latest verified run: **8/8 passed in 639 ms** (PostgreSQL running via `docker compose up -d`).

| Suite                                                           | Coverage                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`tests/logic.test.mjs`](tests/logic.test.mjs) (7 unit tests)   | Legal-ball overs, run rate rounding, bucket mapping & distance, `10`/`3`/`0` scoring, innings team alternation, wide/no-ball/boundary/wicket commentary, 3-highlight fallback summaries, and AI JSON hallucination rejection                                                                                                                                                                   |
| [`tests/api.test.mjs`](tests/api.test.mjs) (integration & load) | Health & matches, strict Bearer auth (`401`), signup/login/duplicate (`409`), fan vs admin RBAC (`403`/`201`), over-locking (`409`), real `10`/`3`/`0` DB scoring, innings completion + `innings_summary` WS event + transition to innings 2, Ask the Match (grounded + refusal), WS replay ordering, chat moderation (`422`), rate limit (`429`), and **50-client `< 1 s` WebSocket fan-out** |

---

## Project Structure

```text
├── server.mjs            # Express API, WebSocket hub, simulator, and AI orchestration
├── lib/match-logic.mjs   # Pure domain helpers (scoring, overs, commentary, summary guardrails)
├── db/schema.sql         # PostgreSQL tables and indexes
├── scripts/init-db.mjs   # Standalone schema initializer
├── public/               # Mobile-first web client (index.html, app.js, styles.css, tokens.css, base.css)
├── tests/                # Unit tests (logic.test.mjs) & contract/load suite (api.test.mjs)
├── docs/                 # Product, requirements, wireframes, flows, technical & schema docs
├── ARCHITECTURE.md       # System architecture diagram and notes
└── docker-compose.yml    # Local PostgreSQL 16 setup
```

---

## Roadmap

- [x] **M1–M7** Auth/roles, sequenced live feed, WS replay, predictions & leaderboard, moderated rate-limited chat, grounded AI commentary & Q&A, responsive accessible UI
- [x] **G2** Looping innings + AI innings summary with 3 highlights on innings end
- [x] Unit tests, expanded contract tests, and 50-client `< 1 s` WS fan-out verification
- [ ] **G1** Redis pub/sub adapter to scale the WebSocket hub across 2+ instances
- [ ] **Bonus** Wicket push notifications, offline PWA scorecard (manifest + service worker), and voice **Ask the match**

---

## Additional Docs

- [Requirements & API spec](docs/REQUIREMENTS.md)
- [Architecture](ARCHITECTURE.md)
- [Technical design](docs/TECHNICAL_DESIGN.md) · [Database schema](docs/DATABASE_SCHEMA.md)
- [Product overview](docs/PRODUCT.md) · [User flows](docs/USER_FLOWS.md) · [Wireframes](docs/WIREFRAMES.md)
