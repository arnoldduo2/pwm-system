import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test as base, expect, type Page } from "@playwright/test";
import { createBrainService, type BrainService } from "../../src/service/brain-service.js";
import { DB_FILENAME, openDb } from "../../src/storage/db.js";
import { startUiServer } from "../../src/ui/server.js";
import type { UiServer } from "../../src/ui/types.js";

/** What the tests look for on the pages: every text here is in the seeded store. */
export const SEED = {
  project: "Shop",
  entry: { id: "shop-cents", text: "Cart totals are computed in cents." },
  decision: { id: "shop-ledger", text: "The ledger is kept as append-only rows, one per posting." },
  record: "Checkout rework",
  checkpoint: "Halfway through the checkout rework.",
  proposal: "Refunds are issued to the original payment method.",
  spareProposal: "Invoices are numbered per calendar year.",
  document: "Phase 1 implementation plan",
} as const;

const PLAN = `# ${SEED.document}

## Storage
Use SQLite with immutable revisions.
`;

export interface World {
  readonly ui: UiServer;
  readonly service: BrainService;
  /** The ids the store gave the seeded session, record and document. */
  readonly session: string;
  readonly recordId: string;
  readonly documentId: string;
}

/**
 * A store of its own in a new temporary folder, never the developer's real one: the store is
 * named outright (`storeFlag`), the environment is empty, and the home and config folders are
 * temporary too, so no default path can be reached.
 */
function seedWorld(root: string): Omit<World, "ui"> {
  const temp = fs.realpathSync(os.tmpdir());
  if (!fs.realpathSync(root).startsWith(temp + path.sep)) {
    throw new Error("the end-to-end store must live under the temporary folder");
  }
  const storeDir = path.join(root, "store");
  const home = path.join(root, "home");
  const shop = path.join(root, "shop");
  const vault = path.join(root, "vault");
  const moduleDir = path.join(root, "module");
  for (const dir of [home, shop, vault, moduleDir]) fs.mkdirSync(dir, { recursive: true });

  const service = createBrainService({ env: {}, moduleDir, storeFlag: storeDir, home });
  service.seed({
    version: 1,
    projects: [
      { id: "shop", name: SEED.project, root: shop },
      { id: "vault", name: "Vault", root: vault, visibility: "private" },
    ],
    entries: [
      {
        id: SEED.entry.id,
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        triggers: ["cart totals"],
        fact: SEED.entry.text,
      },
      {
        id: SEED.decision.id,
        scope: "project",
        scopeKey: "shop",
        type: "decision",
        stability: "decision",
        triggers: ["ledger format"],
        fact: SEED.decision.text,
      },
      {
        id: "shop-pnpm",
        scope: "project",
        scopeKey: "shop",
        type: "procedure",
        stability: "decision",
        triggers: ["package script"],
        fact: "Always use pnpm for every package script in this repository.",
      },
      {
        id: "shop-secret",
        scope: "project",
        scopeKey: "shop",
        type: "fact",
        stability: "decision",
        sensitive: true,
        triggers: ["vault door"],
        fact: "The vault door code is marmalade.",
      },
    ],
  });

  const opened = service.openSession({ host: "claude-code", hostSessionId: "e2e-one", cwd: shop });
  if (opened === null) throw new Error("the seeded store did not open a session");
  const session = opened.id;
  service.reportCheckpoint({ cwd: shop, session, kind: "progress", summary: SEED.checkpoint });

  const plans = path.join(home, ".claude", "plans");
  fs.mkdirSync(plans, { recursive: true });
  const plan = path.join(plans, "sharded-tide.md");
  fs.writeFileSync(plan, PLAN);
  const documentId = service.trackArtifact({ file: plan, cwd: shop }).artifact.id;
  const { record } = service.saveSessionRecord({
    cwd: shop,
    session,
    title: SEED.record,
    entries: [SEED.entry.id],
    artifacts: [documentId],
  });

  const hostSession = { host: "mcp", id: "e2e-proposer", adoptFrom: "claude-code" };
  for (const [text, trigger] of [
    [SEED.proposal, "refund method"],
    [SEED.spareProposal, "invoice numbering"],
  ] as const) {
    const result = service.submitProposal({
      cwd: shop,
      hostSession,
      input: {
        kind: "new-entry",
        sourceClass: "stated",
        reason: "worth keeping",
        entry: { type: "fact", text, triggers: [trigger] },
      },
    });
    if (result.outcome !== "queued") {
      throw new Error(`the seeded proposal was not queued: ${result.outcome}`);
    }
  }

  // The server reads a store that exists and is current, and only this one.
  openDb(path.join(storeDir, DB_FILENAME)).close();
  if (path.resolve(service.uiStore().dir) !== path.resolve(storeDir)) {
    throw new Error("the service resolved a store other than the temporary one");
  }
  return { service, session, recordId: record.id, documentId };
}

interface WorkerFixtures {
  world: World;
}

export const test = base.extend<{ page: Page }, WorkerFixtures>({
  world: [
    // Playwright reads a fixture's needs from this parameter: it has none.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "pb-e2e-"));
      let ui: UiServer | undefined;
      try {
        const seeded = seedWorld(root);
        ui = await startUiServer({
          service: seeded.service,
          port: 0,
          staticDir: path.resolve(import.meta.dirname, "..", "..", "plugin", "ui"),
          now: () => new Date(),
        });
        await use({ ...seeded, ui });
      } finally {
        await ui?.close();
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    },
    { scope: "worker" },
  ],
  // Each test's browser arrives connected: a new one-time link, exchanged once by the page.
  page: async ({ page, world }, use) => {
    await connect(page, world);
    await use(page);
  },
});

/** Opens a newly minted link and waits until the page holds its secret and shows the shell. */
export async function connect(page: Page, world: World): Promise<void> {
  await page.goto(world.ui.link());
  await expect(page.getByRole("navigation", { name: "Pages" })).toBeVisible();
}

/** The address of the server's own pages, without any code. */
export function origin(world: World): string {
  return `http://127.0.0.1:${String(world.ui.port)}`;
}

export { expect };
