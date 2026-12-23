# Krikbuzz Live — Database schema

PostgreSQL is the source of truth. Names are proposed implementation names; API wire fields remain those in `REQUIREMENTS.md`.

## Tables

| Table | Important fields and constraints |
| --- | --- |
| `users` | `id`, unique normalized `email`, `name`, `password_hash`, `role` (`fan` or `admin`), timestamps. |
| `matches` | `id` (including `demo`), teams, status, current innings, simulator configuration, timestamps. |
| `balls` | `id`, `match_id`, `seq`, `innings`, `over_number`, `ball_in_over`, batter/bowler, batter runs, extras/type, wicket details, created time; unique `(match_id, seq)`. |
| `predictions` | `id`, `user_id`, `match_id`, `innings`, `over_number`, `bucket`, points, created time; unique `(user_id, match_id, innings, over_number)`. |
| `chat_messages` | `id`, `user_id`, `match_id`, `text`, moderation status, created time; index `(match_id, created_at)`. |
| `ball_commentary` | `ball_id` primary/foreign key, text, generation status, timestamps. Independent lifecycle from ball persistence. |

## Integrity and query patterns

- Allocate `seq` transactionally per match; index `(match_id, seq)` for replay and latest-ball reads.
- Store no-ball/wide and other extras explicitly so legal-ball counting and total runs are unambiguous.
- Keep role in `users`; never accept role changes from signup payloads.
- Prediction uniqueness is backed by a database unique constraint. Serialize prediction creation with over start to make the lock boundary race-safe.
- Add indexes for match standings/predictions and match chat timelines as query volume warrants.
- User deletion policy should preserve historical score and chat integrity; prefer deactivation or anonymization over cascading match data deletion.
