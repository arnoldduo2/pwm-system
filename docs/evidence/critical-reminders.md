# Critical reminder lines

Built 2026-12-22 on `fix/critical-reminders` (`cad9135`). Rules: `docs/operating-policy.md`, the reminder line item.

## Owner decisions, 2026-12-22

- Every pack names each critical rule in scope that the task did not match, in one short line, on every prompt. This
  replaces the 2026-12-16 choice not to put critical rules in every pack.
- The MVP bar for retrieval is zero required critical rules missed on the blind set, matched or named in a reminder.
  Overall recall is reported as a known limit and does not block alpha.3.
- No transformer ranker is built (`ranker-spike.md`: no-go).

## Figures

A rule counts as delivered when its id is in the pack. That does not show that an agent acts on it.

| Set | critical required | missed by matching | missed after reminders | mean reminder tokens per pack |
| --- | --- | --- | --- | --- |
| blind (84 cases) | 32 | 14 | 0 | 222 |
| old held-out (60) | 32 | 8 | 0 | 181 |
| route (60) | 26 | 10 | 1 | 212 |

Matched figures are unchanged: blind recall 47.6% (60 of 126), 58.7% (74 of 126) counting reminders. The blind and
route rows were recounted with a separate script and agree.

The one route miss is `fl-04`: `accounts-double-entry` is scoped to the area `tally:accounts`, and the test passes no
area. A critical rule scoped to an area is not named when the session's area is unknown.

## Not verified

- A live host session.
- A store with many critical rules: lines are capped at about 300 tokens, and the rest are counted, not named.
