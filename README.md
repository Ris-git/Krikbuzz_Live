# Krikbuzz Live

**Real-time, mobile-first cricket match centre built for low-latency fan experiences, lossless reconnect replay, grounded AI, and interactive over predictions.**

Every delivery is persisted with a monotonic sequence number before fan-out, streamed over WebSockets to connected fans in milliseconds, enriched asynchronously with AI commentary, and capped at each innings' end with an AI-generated summary and three highlights.

---

## Highlights

- **Sub-second WebSocket fan-out** — Live deliveries broadcast to all match subscribers at `/ws?matchId=<id>&since=<seq>`. Tested with **50 concurrent clients** receiving every ball well under 1 second (measured **3 ms** spread locally).
- **Lossless reconnect replay** — Reconnecting clients pass their last seen `seq`; the server streams persisted missed balls in order while buffering live events, deduplicates by `seq`, and seamlessly switches to live delivery.
- **Always-live looping demo match (`demo`)** — Built-in simulator emits a delivery every `2.5s`, counts legal balls only for overs/run rate, alternates **India** and **Australia** rosters each innings (`20` overs or `10` wickets per innings), and keeps `seq` monotonically increasing forever so replay never breaks.
- **Predictions & live leaderboard** — Fans predict the next over's runs bucket (`0-5`, `6-10`, `11+`). Enforced server-side: one prediction per fan per over, locked once the over begins, scored automatically on over completion (or all-out) with **10** points for exact, **3** for adjacent, and **0** otherwise.
- **Moderated real-time fan chat** — Live per-match chat with a sliding-window rate limit (**5 messages / 10 s**, HTTP `429`) and dual-layer moderation (local blocklist + LLM check, HTTP `422` for abusive or threatening content).
- **Grounded AI everywhere (never blocks the feed)** — Works with any OpenAI-compatible provider (verified live with **OpenRouter** `openrouter/free`) and degrades gracefully to deterministic fallbacks when unconfigured:
  - **Ball-by-ball commentary**: Deterministic fallback stored & broadcast immediately; LLM refines asynchronously using only the current delivery's structured fields (including `extraType` for wides/no-balls).
  - **Innings summary (3 highlights)**: Persisted and broadcast immediately when an innings ends; LLM rewrites asynchronously and passes strict numeric validation before replacing the fallback.
  - **Ask the match**: Queries PostgreSQL directly for the current score, run rate, top scorer, wickets, specific batter stats, fours/sixes/boundaries, specific over totals, latest delivery, and innings summaries. Refuses unsupported questions and verifies exact number/name preservation before returning any LLM-rephrased sentence.
- **Auth & role-based access** — `scrypt` password hashing with per-user random salt, HS256 JWT Bearer auth with `timingSafeEqual` verification, and server-side `fan` / `admin` role enforcement.
- **Responsive, accessible UI** — Mobile-first Arcade-inspired dark interface with a dynamic scoreboard, pulsing live indicator, collapsible ball-by-ball feed (6 compact / 30 expanded), live innings summary panel, persistent bottom **Ask the match** overlay dock with natural edge fade, loading/empty/error states, keyboard support (`Escape` dismiss, visible focus rings), `aria-live` regions, and `prefers-reduced-motion` support.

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

| Topic | How Krikbuzz Live handles it |
| --- | --- |
| **How a reconnecting fan gets missed balls** | The client connects to `/ws?matchId=<id>&since=<lastSeq>`. The hub immediately attaches a live buffer (`_bufferLive`) while querying Postgres for `seq > since ORDER BY seq ASC`. Once persisted balls finish streaming, buffered events are sorted, deduplicated against the highest sent `seq`, drained, and live streaming resumes with zero gaps or duplicates. |
| **How we stop the AI from inventing stats** | **Commentary** receives only the single delivery JSON (never match history). **Ask the match** executes parameterized SQL first, refuses unsupported intents, and only accepts LLM rephrasing if every number and key proper name matches the source sentence exactly. **Innings summaries** validate that the JSON contains exactly 3 highlights and that every number appears in the authoritative DB stats. |
| **What breaks first at 100,000 fans** | A single Node process's in-memory `socketsByMatch` fan-out loop, `chatRate` Map, and direct PostgreSQL connection pool hits CPU/memory/DB connection limits first. Scaling path: Redis pub/sub across horizontally scaled stateless WS gateway nodes (G1), a shared Redis rate limiter, connection pooling (PgBouncer), read replicas/caching for `/balls`, `/matches`, and `/leaderboard`, and moving the simulator to a single leader worker. |

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Backend** | Node.js 22.9+ (ESM), Express 5, `ws` |
| **Database** | PostgreSQL 16 (Docker Compose) via `pg` |
| **Frontend** | Vanilla HTML5, CSS3 (custom tokens), ES Modules (zero build step) |
| **AI** | OpenAI-compatible Chat Completions (verified with OpenRouter `openrouter/free`) |
| **Auth** | `node:crypto` (`scrypt` + HS256 JWT + `timingSafeEqual`) |
| **Testing** | Built-in `node:test` + `node:assert/strict` (unit + integration + 50-client WS load) |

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

| Variable | Required | Default / Example | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP and WebSocket port |
| `DATABASE_URL` | No | `postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz` | PostgreSQL connection string |
| `JWT_SECRET` | Yes | *(generate random string)* | HMAC secret for signing Bearer JWTs |
| `ADMIN_EMAIL` | Yes | `admin@krikbuzz.local` | Bootstrapped admin email |
| `ADMIN_PASSWORD` | Yes | *(strong password)* | Bootstrapped admin password |
| `ADMIN_NAME` | No | `Krikbuzz Admin` | Display name for admin user |
| `INNINGS_OVERS` | No | `20` | Legal overs per innings before transition |
| `SIMULATOR_INTERVAL_MS` | No | `2500` | Simulator cadence (`1000`–`3000` ms) |
| `AI_BASE_URL` | No | `https://openrouter.ai/api/v1` | OpenAI-compatible base URL |
| `AI_API_KEY` | No | *(empty = fallback mode)* | Provider API key (never commit `.env`) |
| `AI_MODEL` | No | `openrouter/free` | Chat completions model ID |

> **OpenRouter latency note:** When `AI_BASE_URL` targets `openrouter.ai`, the server automatically sends `reasoning: { enabled: false }` and caps `max_tokens` so free-tier reasoning models respond quickly for live chat moderation and commentary.

---

## API Contract

| Method | Endpoint | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Returns `{ "status": "ok" }` (`503` if DB unreachable) |
| `POST` | `/api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (role: `fan`) |
| `POST` | `/api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET` | `/api/auth/me` | Bearer | Returns the authenticated user |
| `GET` | `/api/matches` | Public | Match list with latest innings score, `battingTeam`, `overs`, `runRate`, `maxOvers`, and `seq` |
| `GET` | `/api/matches/:id/balls?since=<seq>&limit=<n>` | Public | Ordered deliveries with `seq > since` (`limit` default `5000`, max `50000`) |
| `GET` | `/api/matches/:id/summaries` | Public | Completed innings summaries with 3 grounded highlights |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5` \| `6-10` \| `11+`); locked once over starts (`409`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked fan scores (`10` exact / `3` adjacent) |
| `GET` | `/api/matches/:id/chat` | Public | Latest 50 chat messages for the match |
| `POST` | `/api/matches/:id/chat` | Bearer | `{ text }`; rate-limited (`429`) and moderated (`422`) |
| `POST` | `/api/matches/:id/ask` | Public | `{ question }` → `{ answer }` grounded in stored DB facts |
| `POST` | `/api/matches/:id/simulate` | Admin | Manually advances one delivery (`403` for non-admin) |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in order, then streams `ball`, `commentary`, `chat`, and `innings_summary` JSON events |

---

## Testing & Verification

Run the full syntax and automated test suite:

```sh
npm test
```

Latest verified run: **8/8 passed in 639 ms** (PostgreSQL running via `docker compose up -d`).

| Suite | Coverage |
| --- | --- |
| [`tests/logic.test.mjs`](tests/logic.test.mjs) (7 unit tests) | Legal-ball overs, run rate rounding, bucket mapping & distance, `10`/`3`/`0` scoring, innings team alternation, wide/no-ball/boundary/wicket commentary, 3-highlight fallback summaries, and AI JSON hallucination rejection |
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
