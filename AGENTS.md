# Project instructions

## Product and docs

- Keep `docs/PRODUCT.md`, `REQUIREMENTS.md`, `USER_FLOWS.md`, `WIREFRAMES.md`, `TECHNICAL_DESIGN.md`, and `DATABASE_SCHEMA.md` aligned with product behavior and one another.
- Keep `ARCHITECTURE.md` synchronized with `docs/TECHNICAL_DESIGN.md` because the project submission checklist requires it.
- Update `README.md` when setup, features, demo credentials, or AI usage change. Never commit real secrets; keep local credentials in environment variables and show placeholders in `.env.example`.
- Preserve the required endpoint paths and JSON contract from the problem statement.
- Keep `docs/mockup.html` as a dependency-free, responsive visualization of the match centre. Update `docs/WIREFRAMES.md` if its layout or interactions change.

## Engineering

- Use Node.js ES modules for the current server and browser JavaScript for the client. Validate inputs at API boundaries and enforce roles on the server.
- Treat the database as the source of truth for score, sequence replay, prediction outcomes, and Ask the Match answers.
- Live delivery must not wait on AI commentary. Keep LLM calls server-side and handle provider failure gracefully.
- Add tests for behavior changes and document commands and outcomes in the README.
