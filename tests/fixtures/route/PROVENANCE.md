# Where the blind route set comes from

The model-bridge route was unavailable, as in wave 5a, so separate Claude subagents wrote the set.
Difference from the plan: these were subagents that read the files named to them, not callers with no
tools. Their prompts and replies are not recorded here.

Every one of them also got the session-start Project Brain card and the git status from a hook. The
case writer saw that card and reported that it showed nothing about lanes or retrieval.

## What each could read, in commit order

| Step | File | Could read |
| --- | --- | --- |
| Skills and run records | `skills.json` | `../eval/facts.json` |
| Cases | `cases.json` | facts, skills |
| Second labels, independent | (compared, see below) | facts, skills, the tasks without labels |
| Triggers | `triggers.json` | facts, skills |

None was given the rules table of the plan. No route trigger existed when the cases were written and
labelled.

## Labels

The two labellings agreed on the lane in 57 of 60 cases. For rt-21, fl-12 and fl-21 the case writer's
label was kept; it was the more cautious one. `mustRetrieve` is the union of the two, which added 2
ids.

## Notes on the files

- `skills.json` gives run records as `runs: {success, failure}`. The store keeps run records only for
  skills, so the runs written on procedures have no effect when the set is loaded.
- `triggers.json` covers the entries of `skills.json`. The facts use `../eval/triggers.json`.
- `cases.json` was changed once after it was committed: `46d09b2`, after `a0930d1`, added the ids of the
  union to `mustRetrieve` (`tally-weighbridge-manual` on rx-08, `led-bank-match` on rt-19) and reformatted
  the file. No task or lane changed. No other file of the set was edited. No route had been measured, and
  no router written, at that time.
- `manifest.json` holds the hashes of the files as measured, with those of the two eval files the set is
  measured with.
