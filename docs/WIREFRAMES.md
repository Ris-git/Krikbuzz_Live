# Krikbuzz Live — Wireframes

The companion [`mockup.html`](mockup.html) is the first visual artifact. It is static and dependency-free; the values and chat are illustrative. Use it to agree on hierarchy and responsive behavior before wiring the UI to APIs.

## Match centre — mobile

```text
┌──────────────────────────────┐
│ KRIKBUZZ   ● LIVE   [profile]│
│ IND                         AUS│
│ 184/4       18.2 ov  RR 10.04 │
│ Need 37 from 10 balls         │
│ [● ● 1 4 W ·]  Last over      │
├──────────────────────────────┤
│ Commentary | Scorecard        │
│ 18.2  FOUR  Driven through... │
│ 18.1  1 run  Worked to deep...│
│ 17.6  DOT    Good length...   │
├──────────────────────────────┤
│ PREDICT NEXT OVER             │
│ [0–5] [6–10] [11+]  [Predict] │
│ Locks when the over starts    │
├──────────────────────────────┤
│ Ask the match                 │
│ [Who is top scorer?     ][Ask]│
├──────────────────────────────┤
│ Fans | Leaderboard            │
│ Avatar  message...            │
│ [Say something...       ][➤]  │
└──────────────────────────────┘
```

## Wider screens

Use a centered content width. Keep the scoreboard and ball feed in the main column; place prediction, leaderboard, and chat in a secondary column. Keep the Ask the Match entry visible without covering live content. On small screens these sections stack in the order shown above.

## States and interaction notes

- **Loading:** preserve the match shell and show labeled placeholders for score and feed; avoid implying the score is zero.
- **Empty:** explain when there are no balls, leaderboard entries, or chat messages yet.
- **Disconnected:** show a visible reconnecting status; on reconnect replay from the last applied `seq` before showing the live status.
- **Error:** identify the affected action and allow retry without clearing the current score.
- **Prediction:** clearly show selected bucket and locked/accepted state; disable options once the over starts.
- **Accessibility:** semantic headings and landmarks, visible keyboard focus, labeled form controls, and polite announcements for new score/feed changes.
