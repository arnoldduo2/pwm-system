import fs from "node:fs";
import path from "node:path";
import type { IntakeResult } from "../src/domain/learning.js";
import type { BrainService } from "../src/service/brain-service.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { reviseEntry } from "../src/storage/store.js";
import { testBrain, tmpDir } from "./helpers.js";

/** A small world for the learning tests: three projects, a few approved entries, a clock. */
export function learningWorld() {
  let now = new Date("2026-11-20T08:00:00Z");
  const clock = () => now;
  const brain = testBrain(clock);
  const shop = tmpDir("pb-shop-");
  const depot = tmpDir("pb-depot-");
  const vault = tmpDir("pb-vault-");
  const outside = tmpDir("pb-outside-");
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root: shop, domains: ["retail"] },
      { id: "depot", name: "Depot", root: depot, domains: ["logistics"] },
      { id: "vault", name: "Vault", root: vault, visibility: "private" },
    ],
    entries: [
      {
        id: "shop-pnpm",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        triggers: ["package script", "install dependency"],
        fact: "Always use pnpm for every package script in this repository.",
      },
      {
        id: "shop-deploy",
        scope: "project",
        scopeKey: "shop",
        type: "procedure",
        stability: "decision",
        triggers: ["deploy billing", "release billing"],
        fact: "Deploy the billing service after running the database migration script on staging.",
      },
      {
        id: "shop-ledger",
        scope: "project",
        scopeKey: "shop",
        type: "decision",
        stability: "decision",
        triggers: ["ledger format"],
        fact: "The ledger is kept as append-only rows, one per posting.",
      },
      {
        id: "shop-vat",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        stability: "decision",
        critical: true,
        triggers: ["vat rounding"],
        fact: "Round VAT per line, never per invoice total.",
      },
      {
        id: "depot-pallets",
        scope: "project",
        scopeKey: "depot",
        type: "fact",
        stability: "drift",
        triggers: ["pallet size"],
        fact: "Pallets in the depot are the 1200 by 1000 millimetre kind.",
      },
      {
        id: "house-english",
        scope: "instance",
        type: "constraint",
        stability: "decision",
        triggers: ["write documentation"],
        fact: "Documentation is written in British English.",
      },
    ],
  });
  // A server Claude Code launched (PROJECT_BRAIN_HOST=claude-code), as the plugin's is.
  const mcp = (id: string) => ({ host: "mcp", id, adoptFrom: "claude-code" });
  const service = brain.service;

  return {
    ...brain,
    shop,
    depot,
    vault,
    outside,
    mcp,
    clock,
    advance(ms: number): void {
      now = new Date(now.getTime() + ms);
    },
    /** A new-entry proposal from a session in the shop, unless told otherwise. */
    propose(
      text: string,
      extra: {
        cwd?: string;
        session?: string;
        type?: string;
        triggers?: string[];
        sourceClass?: string;
        scope?: string;
        critical?: boolean;
        domain?: string;
        via?: BrainService;
      } = {},
    ): IntakeResult {
      return (extra.via ?? service).submitProposal({
        cwd: extra.cwd ?? shop,
        hostSession: mcp(extra.session ?? "proposer"),
        input: {
          kind: "new-entry",
          sourceClass: extra.sourceClass ?? "stated",
          reason: "worth keeping",
          entry: {
            type: extra.type ?? "fact",
            text,
            triggers: extra.triggers ?? ["zebra crossing"],
            ...(extra.scope === undefined ? {} : { scope: extra.scope }),
            ...(extra.critical === undefined ? {} : { critical: extra.critical }),
            ...(extra.domain === undefined ? {} : { domain: extra.domain }),
          },
        },
      });
    },
    /** Every byte of the store, to prove a value is nowhere in it. */
    rawStore(): string {
      const files = fs.readdirSync(brain.storeDir).filter((f) => f.startsWith(DB_FILENAME));
      return Buffer.concat(
        files.map((f) => fs.readFileSync(path.join(brain.storeDir, f))),
      ).toString("latin1");
    },
    /** Direct access for assertions the service has no read path for yet. */
    withDb<T>(work: (db: BrainDb) => T): T {
      const db = openDb(path.join(brain.storeDir, DB_FILENAME), { now: clock });
      try {
        return work(db);
      } finally {
        db.close();
      }
    },
  };
}

export type LearningWorld = ReturnType<typeof learningWorld>;

/** Let an entry of the world drift, for tests of what fades with time. */
export function letDrift(w: LearningWorld, id: string): void {
  w.withDb((db) => reviseEntry(db, id, 1, { stability: "drift" }, "drifts", "owner"));
}

/** The id of a proposal an intake result queued; fails the test when it queued none. */
export function queuedId(result: IntakeResult): number {
  if (result.outcome !== "queued" && result.outcome !== "conflict") {
    throw new Error(`expected a queued proposal, got ${JSON.stringify(result)}`);
  }
  return result.proposalId;
}
