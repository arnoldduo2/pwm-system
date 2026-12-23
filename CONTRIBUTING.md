# Contributing to Project Brain

Thank you for helping. This is an early alpha with one maintainer, [@arnoldduo2](https://github.com/arnoldduo2), so please
open an [issue](https://github.com/arnoldduo2/pwm-system/issues) before starting anything large.

## Reporting a problem

Include what you did, what you expected, what happened, your operating system, and the output of `brain doctor`.

**Issues are public.** `brain doctor` prints folder paths, and packs and entries contain your own notes. Remove anything
private before you post. Never attach your `brain.db`.

For a security problem, do not post the details. Open an issue that says only that you found one, and the maintainer
will arrange a private way to share it.

## Setting up

You need Node.js 24.22.1 and pnpm 10.6.5.

```sh
git clone https://github.com/arnoldduo2/pwm-system.git
cd pwm-system
pnpm install
pnpm test
```

The web page has its own packages: `pnpm --dir ui install`, then `pnpm test:ui`.

Turn on the commit gate for your copy. It shows the change and asks first:

```sh
node scripts/install-hooks.mjs
```

**Protect your own memory.** A build that changes the store format upgrades any store it opens, and that cannot be
undone. If you use Project Brain yourself, run `brain backup` first and try changes with `--store <empty folder>`.

## Making a change

1. Branch from `phase/P0-discovery`, the default branch.
2. Add or update a test for any change in behaviour.
3. If you changed `src/`, run `pnpm build` and commit the new `plugin/server/brain.mjs`. If you changed `ui/`, run
   `pnpm build:ui` and commit `plugin/ui/`.
4. Run the checks:

   ```sh
   pnpm format:check
   pnpm typecheck
   pnpm lint
   pnpm test
   ```

5. Open a pull request that says what changed, why, and what you could not test.

Commit messages start with a type, such as `feat:`, `fix:`, `docs:` or `chore:`.

The commit gate looks for secrets on every commit. For code it also checks the bundle, the benchmark, the evaluation
scores and the safety tests. Please do not skip it with `--no-verify`. Some tests have time limits and can fail on a
busy computer, so run a failed test again on its own before you look for a bug.

## Rules that must hold

- An agent never approves its own proposal, and knowledge is trusted only through the steps in the
  [operating policy](docs/operating-policy.md).
- One project's entries never enter another project's automatic pack.
- The core makes no network calls.
- No secrets or real project notes in the repository. Test data is made up.
- A new dependency must be free and open source, pinned to an exact version and listed in
  [docs/dependencies.md](docs/dependencies.md).

A change to one of these needs the maintainer's agreement first.

## Where help is most useful

- Better matching: it finds 47.6% of what a task needs. See the [limits study](docs/evidence/retrieval-limits-study.md).
- Trying it on Linux and macOS.
- Trying the Codex and Antigravity hooks in the real apps.
- Testing the web page with screen readers, Firefox and Safari.

## Licence

By contributing, you agree that your work is released under the [MIT licence](LICENSE).
