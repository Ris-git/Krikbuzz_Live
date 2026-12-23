# Krikbuzz Live — Technical design

## System shape

```mermaid
flowchart LR
  Browser[Responsive HTML CSS JS client] -->|HTTPS REST| API[Node Express API]
  Browser <-->|WebSocket| Hub[ws hub]
  API --> DB[(PostgreSQL)]
  Hub --> DB
  Sim[Demo simulator] -->|commit then publish| DB
  Sim --> Hub
  API --> LLM[Optional OpenAI-compatible LLM]
```

The implementation uses Node.js, Express, `ws`, PostgreSQL, and a static browser client. PostgreSQL is the source of truth. One server instance owns the simulator and WebSocket connections for the MVP. The optional LLM is configured through `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL`; core scoring and ball delivery do not depend on it.

## Delivery and replay

Each ball gets a match-local sequence in a transaction serialized with a PostgreSQL advisory lock. Persist the ball and fallback commentary before publishing it. On WebSocket connection, subscribe and buffer live events, query persisted balls with `seq > since` in ascending order, send replay, discard duplicate buffered ball sequences, then drain buffered events and switch to live delivery. Clients apply only increasing sequences. Client reconnection uses the last applied sequence.

## Scoring

Store batter runs, extras by type, wicket information, innings, over number, and legality. Score equals batter runs plus extras. Overs count legal balls only, so a wide or no-ball is persisted and sequenced without advancing legal balls. Run rate is total runs divided by legal overs. Prediction actual runs are grouped by innings and over and converted into `0-5`, `6-10`, or `11+`.

## API and authorization

The required paths and payloads are listed in `REQUIREMENTS.md` and remain stable. Passwords use Node's scrypt implementation. Bearer tokens are signed with HMAC-SHA256 and expire after seven days. Roles are loaded from PostgreSQL on authenticated requests; signup always creates a fan. An admin account can be bootstrapped from environment variables. In the current browser client the bearer token is held in `sessionStorage`.

## Predictions and chat

Prediction creation and simulator ball insertion use the same advisory lock. The server checks that the requested over has not started and the database constraint prevents duplicate entries. Completed overs score exact buckets at 10 points and adjacent buckets at 3. Chat applies a per-user in-process limit of five messages per ten seconds, then uses an optional LLM moderation check plus a local abuse-word fallback, persists accepted text, and broadcasts it. Use a shared rate-limit store and AI moderation provider configuration when deploying multiple instances.

## AI grounding and limitations

Each ball receives deterministic commentary immediately. An optional LLM may replace it asynchronously using only that ball's fields; provider failure leaves the fallback line in place. Ask the Match handles current score, top scorer, and wicket questions with database queries. For other questions, it can pass a small stored fact set to the configured model, with an instruction to refuse unsupported facts. With no provider configured, unsupported questions are refused. The currently coded moderation fallback is deterministic unless LLM variables are configured.

## Configuration and scale

Copy `.env.example` to `.env`, set a strong JWT secret and admin password, and keep `.env` untracked. Use `docker compose up -d` for local PostgreSQL. At larger fan counts, connection limits, fan-out bandwidth, and database reads become the first pressure points. Redis pub/sub, externalized simulator leadership, read caching, and load testing are future scale work.
