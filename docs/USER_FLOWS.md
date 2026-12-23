# Krikbuzz Live — User flows

## Follow a live match

1. Fan opens the match centre and sees the current score plus connection status.
2. Client loads match metadata and ball history, then connects to the WebSocket using its latest applied sequence.
3. Client applies replayed balls in order, then applies live balls and updates score and feed.
4. If disconnected, client reconnects with its last applied `seq`; duplicate sequence numbers are ignored defensively.

## Sign up or log in

1. Fan submits name, email, and password to signup, or email and password to login.
2. Server validates input, hashes/verifies the password, and returns a bearer token and public user fields.
3. Client stores the token in a secure, HTTP-only session cookie and sends it on authenticated requests.
4. Server derives role from trusted user data, never from a client-supplied role.

## Predict an over

1. Before an over starts, fan selects `0-5`, `6-10`, or `11+` runs.
2. Server verifies authentication, match/innings/over validity, and that the over is not started and the user has no existing prediction.
3. Once the over starts, submissions are rejected. At over completion, system computes actual runs and awards 10 for exact bucket, 3 for an adjacent bucket, otherwise 0.
4. Leaderboard reflects persisted points.

## Chat

1. Authenticated fan submits a message.
2. Server applies rate limiting, moderation, and persistence. Rate-limit rejection returns a suitable 429; moderation rejection returns 422.
3. Accepted message is broadcast to fans in that match.

## Ask the match

1. Fan asks a question in natural language.
2. Server identifies supported match facts and retrieves them from persisted data.
3. Server responds with a concise grounded answer, or says the available data cannot answer. No unsupported statistic is filled in by the model.
