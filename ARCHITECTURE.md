# Krikbuzz Live — Architecture

This mirrors the current implementation notes in [`docs/TECHNICAL_DESIGN.md`](docs/TECHNICAL_DESIGN.md).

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

PostgreSQL stores users, matches, sequenced deliveries, predictions, chat, and commentary. Server roles come from persisted users; signup creates fan accounts, while an environment-configured admin is bootstrapped at startup. Ball records are committed before publication. A reconnecting client supplies its last sequence and receives persisted balls in order before buffered live messages. Commentary starts from a deterministic fallback and may be replaced asynchronously by a configured LLM. Ask the Match queries stored facts and refuses unsupported questions. The MVP uses one server process; Redis fan-out remains a scale enhancement.
