# Where the blind set comes from

Owner decision 2026-12-16: the free model routes failed, so fresh Claude subagents wrote cases and triggers.
Difference from the plan: each agent could read the files named in its prompt and write its result, instead of a call
with no tools. Independence rests on order: no trigger existed when the cases were written and audited.
facts.json was written by the implementer (commit 7bf1581).
