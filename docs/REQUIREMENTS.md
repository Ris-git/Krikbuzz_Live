# Krikbuzz Live — Requirements

## Functional requirements

| ID | Requirement | Acceptance |
| --- | --- | --- |
| M1 | Signup, login, bearer auth, fan/admin roles | Passwords are hashed; protected routes and admin simulation enforce roles server-side. |
| M2 | Persisted, sequenced delivery feed and accurate score | Every delivery has a match-local increasing `seq`; score, wickets, legal-ball overs, and run rate are correct to the ball. |
| M3 | Realtime fan-out and catch-up | WebSocket `/ws?matchId=<id>&since=<seq>` sends missed balls in order before live balls; live fan-out target is under one second. |
| M4 | Over-run predictions | One prediction per fan/innings/over, accepted before the over begins; right bucket earns 10 points and an adjacent bucket earns 3. |
| M5 | Match chat | Chat is realtime per match, limited to five messages per user per ten seconds, and moderated messages are rejected with HTTP 422. |
| M6a | AI ball commentary | One line per ball, generated from ball data only and asynchronously so feed delivery is never blocked. |
| M6b | Ask the match | Answers are derived from stored data; unsupported questions are explicitly declined without invented statistics. |
| M7 | Product quality | Responsive UI, loading/empty/error states, keyboard operation, and screen-reader labels. |

## API contract

- `GET /api/health` → `{ "status": "ok" }`
- `POST /api/auth/signup` accepts `{email,password,name}`; `POST /api/auth/login` accepts `{email,password}`. Both return `{ "token": "...", "user": {...} }`.
- `GET /api/matches`; `GET /api/matches/:id/balls?since=<seq>` → `{ "balls": [...] }` for balls with sequence greater than `since`.
- WebSocket `/ws?matchId=<id>&since=<seq>` emits each ball as JSON with `type: "ball"` and integer `seq`.
- `POST /api/matches/:id/predictions` accepts `{innings, over, bucket}` where bucket is `0-5`, `6-10`, or `11+`.
- `GET /api/matches/:id/leaderboard`; `POST /api/matches/:id/chat` accepts `{text}`; `POST /api/matches/:id/ask` accepts `{question}` and returns `{ "answer": "..." }`.
- `POST /api/matches/:id/simulate` is admin only.

## Demo and operational requirements

- Match id `demo` is always live and generates at least one delivery every three seconds, looping indefinitely.
- Data persists across service restarts; simulator state resumes from the latest persisted sequence.
- LLM access is configured server-side through environment variables. Provider failure cannot interrupt scoring, storage, or ball fan-out.

## Later enhancements

- Redis pub/sub for multiple WebSocket instances; innings summary; wicket push notifications; offline scorecard PWA; voice Ask the Match.
