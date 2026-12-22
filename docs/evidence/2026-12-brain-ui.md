# Brain UI (wave 6): acceptance evidence

Built 2026-12-20 on branches `wave6/brain-ui` (server: `src/ui/`, root `tests/ui-*`, the server bundle) and
`wave6/brain-ui-frontend` (pages: `ui/`, `plugin/ui/`). Plan: `docs/superpowers/plans/2026-12-20-brain-ui.md`.
Design: `docs/superpowers/specs/2026-12-20-brain-ui-design.md`. Not merged into `phase/P0-discovery`, not pushed,
not live. No store migration. The root package gained no dependency.

**Update, 2026-12-22.** Merged into `phase/P0-discovery` and live since 2026-12-20. For alpha.3 the design pictures
were taken out of the unpublished history, which changed the id of `1672830` and of every commit built on it. The ids
in this file are the old ones. Old to new: `1672830` `abbff54`, `0584d9c` `883e69e`, `4ce5499` `e649763`, `05d6f39` `5b85f51`,
`956c01c` `3ea7d43`, `4f146df` `56a179f`, `58ea850` `cf23c0e`, `8b8227e` `b4a4941`, `d8d5db0` `dfa6634`, `67470d6`
`3233221`, `c80212f` `103f186`, `2a91683` `8bcc84a`, `6bb525a` `4b53041`, `a6ed661` `0e49c00`; in the two retrieval
notes, `cad9135` `fe1f6d9` and `bd02c36` `9ea209d`.

This note covers the front-end side and plan Task 12, Steps 1 to 5. The server side has its own notes in the
server session's report. **Step 6, the rehearsal on a copy of the real store, has not been run: it is the
owner's step, and its result belongs at the end of this file.**

## What was built (front-end)

| Commit | Result |
| --- | --- |
| `1672830` | "Brain Dark" restyle of Vault, Sessions and Documents, a light theme derived from the same tokens, read-only Decisions and Proposals pages |
| `0584d9c`, `4ce5499`, `05d6f39` | Proposals page follows the server's route contract and row type |
| `956c01c` | System page: hosts, hooks, the store and what goes out, as a flow view and as tables |
| `4f146df` | Memory graph page (cytoscape 3.35.1, loaded only when the page opens), filters, details drawer, list view |
| `58ea850` | Review queue, the shared confirm dialog, owner change buttons on proposal and entry pages |
| `8b8227e` | Pages take allowed actions, undo and sensitive flags from the server instead of guessing |
| `d8d5db0` | Nine findings from the final code and security review fixed (paging, store-busy, double submit, lint bans, dev proxy) |
| `67470d6`, `c80212f` | Pages follow the server's two fix rounds: truncation notes, exported names and limits, ever-sensitive rule |
| `2a91683` | The Stitch design pictures removed from the repo (they showed wording and ids from a real store) |
| `6bb525a` | Accessibility findings fixed |
| `a6ed661` | End-to-end tests with Playwright |

Dependencies added, all in `ui/` and exact-pinned: `cytoscape` 3.35.1 (runtime), `@playwright/test` 1.66.1 and
`@axe-core/playwright` 4.14.1 (development only).

## End-to-end run (Task 12, Steps 1 and 2)

`ui/e2e/` starts `startUiServer` on port 0 over a store seeded in a new temporary folder
(`fs.mkdtemp` under the OS temp folder). The fixture throws if that folder is not under the temp folder or if
the service resolves any other store; the environment passed to the service is empty and its home folder is
temporary too. The folder is deleted afterwards. The CLI is not used.

`ui.spec.ts`, 12 tests:

1. The link's code leaves the address bar; browser storage and cookies stay empty.
2. The vault tree loads and an entry opens from it.
3. A sensitive entry's words are not on the page.
4. Session search finds the seeded record and opens it with its linked entry and document.
5. A session page and a document page open from their lists.
6. The decisions page opens the seeded decision.
7. The graph draws for a chosen project (node and link counts, a painted canvas pixel, the list view).
8. The system page shows the seeded counts and host rows.
9. A reload without a code shows the "fresh link" state.
10. A link works once; a successful exchange cancels the other unused link; a newly minted link connects a
    second browser while the first still works.
11. Cut-off: after `revoke()` a working page gets `401 no-secret`, shows "fresh link", and a new link connects.
12. A proposal is approved through the confirm dialog: the dialog shows the store's text, the proposal leaves
    Pending and appears under Approved, and the counts follow.

Result: 75 tests passed (12 above and 63 accessibility tests), three runs in a row by the implementer
(`20261220-224632-39fe13`, `20261220-224755-e3e4ee`, `20261220-224918-8620c5`) and once more in review
(`20261220-225538-21e585`). One flake was found and root-caused while writing the tests: a key press sent
before a tree node's children had loaded is dropped; the test now waits for the child.

## Accessibility pass (Task 12, Step 3)

`a11y.spec.ts` runs axe with the WCAG 2.0, 2.1 and 2.2 A and AA rule sets on 18 views, in dark and in light:
vault tree, entry page, sensitive entry page, vault search, vault list, decisions, proposals with its drawer,
the confirm dialog, session page, session search, record page, document page, review item drawer, finding
drawer, system, graph, graph list with a node drawer, and the fresh-link state.

Found and fixed (`6bb525a`):

- Two nav links and two graph-list links had an accessible name that did not contain their visible text.
- Links inside text were told apart by colour only; they are now underlined.
- Graph list action cells overlapped the next row when they wrapped (target size).
- Three named scrolling text blocks had a name on an element that may not carry one; they now have a group role.
- Closing a drawer dropped focus to the top of the page, and Escape did nothing. Drawers now close on Escape
  and return focus to the control that opened them.

After the fixes: no axe violation on any of the 18 views in either theme. One rule result is filtered in the
test as a false positive (an expanded tree item, where axe counts the children's text as its name).

Keyboard, tested: every visible enabled control is reached by Tab and shows a focus ring; the skip link is the
first stop; the tree works with arrow keys and Enter; tab lists with arrow keys; the confirm dialog starts on
Cancel, keeps Tab inside, and Escape or Cancel closes it and returns focus with nothing changed.

Contrast, computed for both themes against every background the token is used on: all text tokens are at or
above 4.5:1 (the lowest is muted text, 5.25:1 in dark), control borders and the focus ring are at or above 3:1.
Three pairs are below 3:1 and were left: the decorative divider colour, two light-theme status dots that always
sit beside a text label, and pill borders (the pill text carries the meaning).

Left, with the reason: the Session, Document and Decision detail panes close through a link that navigates, and
focus is not returned to the list afterwards; the same happens when approving from a drawer removes its row.
Fixing it needs route-level focus handling.

## Checks (Task 12, Step 5)

All through agentrun, each its own run, on `a6ed661`:

| Command | Exit | Run |
| --- | --- | --- |
| `pnpm --dir ui typecheck` | 0 | `20261220-225440-a2d3ed` |
| `pnpm --dir ui test` (19 files, 177 tests) | 0 | `20261220-225451-76022d` |
| `pnpm --dir ui lint` | 0 | `20261220-225505-f6f32a` |
| `pnpm --dir ui format:check` | 0 | `20261220-225522-e96e5b` |
| `pnpm build:ui` | 0 | `20261220-225527-b0dbc7` |
| `pnpm --dir ui exec playwright test` (75 tests) | 0 | `20261220-225538-21e585` |
| `pnpm typecheck` | 0 | `20261220-225707-5fd9bb` |
| `pnpm lint` | 0 | `20261220-225719-1aafdf` |
| `pnpm check-secrets` | 0 | `20261220-225815-62fdff` |
| `pnpm test` (159 files, 2838 passed, 3 expected failures, 3 skipped) | 0 | `20261220-225817-6f03a7` |
| `pnpm format:check` | **1** | `20261220-225800-0e5109` |

The root format check fails on 31 files: 30 under `src/` and root `tests/` that were committed unformatted (the
commit gate does not run prettier), and one generated file, `ui/test-results/.last-run.json`, which Playwright
writes and the root `.prettierignore` does not list. No file under `ui/src` or `ui/e2e` fails. Not fixed here:
those files belong to the server side.

`pnpm build` (the server bundle) was not run on the front-end branch; the server session builds and commits it.

## Not covered

- `brain ui` through the CLI: a real terminal, the announcement and the Enter and `r` keys, Ctrl+C in a Windows
  console. The end-to-end tests call the server module directly.
- A run against a real store. Nothing in this work read or wrote one.
- Screen readers (NVDA, JAWS, Narrator); Firefox and WebKit; narrow screens, 200% zoom, forced colours,
  reduced motion.
- Code expiry by time, and the reject, undo, archive and reveal actions in a browser (root tests cover the
  server side; page tests cover the dialog with a mocked server).
- Keyboard use of the graph canvas itself; its list view is the keyboard alternative and is covered.

## Open

- Step 6, the rehearsal on a copy of the real store (owner).
- The owner's go before merging into `phase/P0-discovery`: merging makes `plugin/` live at once.
- Before any push: commit `1672830` still holds the removed design pictures in history (owner cleans it).
- The Documents list and page show a tracked file's absolute path, while session rows hide the working folder.
  Left as it is for the owner to judge.
