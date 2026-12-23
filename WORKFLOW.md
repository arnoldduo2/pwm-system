# Workflow Handoff — Antigravity -> Claude Code

## Brand Assets, Icons & Favicons (Committed)

- **Commit:** `72a7aa4` (`phase/P0-discovery`) — `feat(brand): add Project Brain logo, icons, favicons and README banner`
- **Brand kit (`assets/brand/`):**
  - `logo-emblem.png` (1024x1024 luminous 3D anatomical AI brain emblem)
  - `banner.png` (1280x720 README hero banner)
  - `logo-mark.svg` (512x512 vector anatomical brain with neon memory-region circuits)
  - `favicon.svg` (64x64 simplified high-contrast tab icon)
  - `icon-512.png`, `icon-192.png`, `apple-touch-icon.png` (180x180)
  - `favicon-32x32.png`, `favicon-16x16.png`, `favicon.ico` (16/32/48px multi-size)
- **Wired into UI & Plugin:**
  - `ui/public/` holds the favicon/icon suite and `manifest.json` (`theme_color` / `background_color` `#0b0d11`).
  - `ui/index.html` links `favicon.svg`, PNG favicons, `favicon.ico`, `apple-touch-icon.png`, `manifest.json`, and dark/light `theme-color` meta tags.
  - `ui/src/components/icons.tsx`: updated `BrainMark` to a matching 24x24 anatomical brain-with-core stroke icon (`currentColor`, CSP-safe).
  - `README.md`: added `assets/brand/banner.png` at the top.
  - `plugin/ui/`: rebuilt via `pnpm build:ui` so `brain ui` serves all new assets (`src/ui/static.ts` already maps `.svg`, `.png`, `.ico`, `.json`).
- **Verification run:** `pnpm build:ui`, `pnpm test:ui` (19 files / 177 tests passed), `eslint ui/src/components/icons.tsx`, and `prettier --check` on all modified files all passed.

## Notes for Claude Code

- **Project Brain memory store:** Antigravity's MCP server build only supports schema 18 while the local store is schema 20, so this change has not been recorded in Project Brain yet. Please record the new `assets/brand/` layout and `ui/public/` favicon/manifest conventions in Project Brain if appropriate.
- **Keep `ui/public/` and `assets/brand/` in sync** if any icon or manifest is updated in the future, and re-run `pnpm build:ui` to refresh `plugin/ui/`.
