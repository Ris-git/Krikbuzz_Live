# Krikbuzz Live — Product

## Product vision

Krikbuzz Live is a mobile-first match centre fans can leave open during a cricket match. It combines a correct live score, a reliable ball-by-ball timeline, predictions, fan conversation, and AI features grounded in match data.

## Users

- **Fan:** follows matches, predicts an over's run bucket, chats, checks the leaderboard, and asks match questions.
- **Admin:** has fan capabilities and can start or control match simulation through protected server operations.

## MVP experience

The always-live `demo` match is available without requiring a real fixture feed. Fans can inspect the current score and recent deliveries, reconnect and catch up, join predictions before an over starts, chat, and ask supported questions. Authentication is required for predictions and chat; match viewing can be public.

## Product principles

- Score state is derived from persisted deliveries.
- Reconnects recover every missed delivery in sequence.
- AI commentary is supplemental and never delays delivery updates.
- AI answers use stored match facts and decline unsupported questions.
- Mobile use, accessible controls, and clear connection/error states are first-class.

## Success criteria

- Required API contract passes integration checks.
- Connected fans receive every ball within one second; reconnect replay is complete and ordered.
- Predictions lock and score correctly; chat enforces rate limits and moderation.
- The interface works on narrow and wide screens and exposes useful loading, empty, and error states.
