import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Phase-zero decision batches (wave 4, Task 7).

afterEach(cleanup);

interface Decision {
  text: string;
  rationale?: string;
  triggers?: string[];
}

const THREE: Decision[] = [
  {
    text: "The mobile app is built with Flutter, not React Native.",
    triggers: ["mobile framework"],
  },
  {
    text: "Invoices are issued in euro only, whatever the customer pays in.",
    triggers: ["invoice currency"],
  },
  {
    text: "Quarry reports are exported as parquet files, never as csv.",
    triggers: ["report format"],
  },
];

function submit(
  w: LearningWorld,
  decisions: Decision[],
  extra: { cwd?: string; session?: string; note?: string } = {},
) {
  return w.service.submitDecisionBatch({
    cwd: extra.cwd ?? w.shop,
    hostSession: w.mcp(extra.session ?? "phase-zero"),
    input: {
      ...(extra.note === undefined ? {} : { note: extra.note }),
      decisions: decisions.map((d) => ({
        text: d.text,
        rationale: d.rationale ?? "The owner said so at the start.",
        triggers: d.triggers ?? ["phase zero"],
      })),
    },
  });
}

function cli(w: LearningWorld, interactive = true) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readStdin: () => Promise.resolve("{}"),
    startMcp: () => Promise.resolve(),
    env: { PROJECT_BRAIN_HOME: w.storeDir },
    cwd: w.shop,
    moduleDir: tmpDir("pb-module-"),
    bundlePath: path.join(w.storeDir, "brain.mjs"),
    home: w.home,
    appData: w.home,
    confirm: () => Promise.resolve(true),
    interactive,
    now: w.clock,
  };
  return { io, out, err };
}

describe("submit_decision_batch", () => {
  it("lands a batch of 3 as 3 waiting proposals under one id", () => {
    const w = learningWorld();
    const report = submit(w, THREE, { note: "Stack choices from the kickoff." });
    expect(report.batchId).toMatch(/^batch-/);
    expect(report.results.map((r) => r.outcome)).toEqual(["queued", "queued", "queued"]);
    const batch = w.service.ownerBatch(report.batchId ?? "");
    expect(batch.note).toBe("Stack choices from the kickoff.");
    expect(batch.items).toHaveLength(3);
    expect(batch.items.every((i) => i.status === "open")).toBe(true);
  });

  it("refuses 16 items, and an empty batch", () => {
    const w = learningWorld();
    const sixteen = Array.from({ length: 16 }, (_, i) => ({
      text: `Decision number ${String(i)} about the quarry uses the ${String(i)}th lantern.`,
    }));
    const report = submit(w, sixteen);
    expect(report.batchId).toBeNull();
    expect(report.results).toEqual([]);
    expect(report.note).toMatch(/Not saved/);
    expect(submit(w, []).batchId).toBeNull();
  });

  it("refuses an item with a secret and keeps the rest", () => {
    const w = learningWorld();
    const key = ["AKIA", "IOSFODNN7", "EXAMPLE"].join("");
    const report = submit(w, [
      THREE[0] as Decision,
      { text: `Deploys use the key ${key} for the bucket.`, triggers: ["deploy key"] },
      THREE[2] as Decision,
    ]);
    expect(report.results.map((r) => r.outcome)).toEqual(["queued", "refused", "queued"]);
    expect(w.service.ownerBatch(report.batchId ?? "").items).toHaveLength(2);
    expect(w.rawStore()).not.toContain(key);
  });

  it("files a private project's batch under that project only", () => {
    const w = learningWorld();
    const report = submit(
      w,
      [{ text: "The vault ledger is sealed every Friday evening.", triggers: ["vault seal"] }],
      {
        cwd: w.vault,
      },
    );
    expect(report.batchId).not.toBeNull();
    const here = w.service.ownerQueue({ project: "shop" });
    expect(here.some((i) => i.batch !== undefined)).toBe(false);
    const there = w.service.ownerQueue({ project: "vault" });
    expect(there.some((i) => i.batch?.id === report.batchId)).toBe(true);
    const pack = w.service.getContext({ cwd: w.shop, task: "vault ledger sealed Friday" });
    expect(JSON.stringify(pack)).not.toContain("sealed every Friday");
  });
});

describe("brain approve --batch", () => {
  it("approves all but the excepted proposal, which stays waiting", async () => {
    const w = learningWorld();
    const report = submit(w, THREE);
    const ids = report.results.map((r) => r.proposalId ?? 0);
    const owner = cli(w);
    const code = await runCli(
      ["approve", "--batch", report.batchId ?? "", "--except", String(ids[1])],
      owner.io,
    );
    expect(code).toBe(0);
    const states = w.service.ownerBatch(report.batchId ?? "").items.map((i) => i.status);
    expect(states).toEqual(["approved", "open", "approved"]);
  });

  it("refuses without a terminal, and names an excepted number that is not in the batch", async () => {
    const w = learningWorld();
    const report = submit(w, THREE);
    const agent = cli(w, false);
    expect(await runCli(["approve", "--batch", report.batchId ?? ""], agent.io)).toBe(1);
    const owner = cli(w);
    expect(
      await runCli(["approve", "--batch", report.batchId ?? "", "--except", "9999"], owner.io),
    ).toBe(2);
    expect(w.service.ownerBatch(report.batchId ?? "").items.every((i) => i.status === "open")).toBe(
      true,
    );
  });

  it("rejects a whole batch with brain reject --batch", async () => {
    const w = learningWorld();
    const report = submit(w, THREE);
    const owner = cli(w);
    expect(await runCli(["reject", "--batch", report.batchId ?? ""], owner.io)).toBe(0);
    expect(
      w.service.ownerBatch(report.batchId ?? "").items.every((i) => i.status === "rejected"),
    ).toBe(true);
  });

  it("an agent cannot approve its own batch", () => {
    const w = learningWorld();
    const report = submit(w, THREE);
    const first = report.results[0]?.proposalId ?? 0;
    const refused = w.service.agentDecide({
      cwd: w.shop,
      hostSession: w.mcp("phase-zero"),
      id: first,
      action: "approve",
    });
    expect(refused.outcome).toBe("refused");
    const chat = w.service.approveProposal({
      cwd: w.shop,
      hostSession: w.mcp("phase-zero"),
      id: first,
    });
    expect(chat.outcome).toBe("refused");
    expect(w.service.ownerBatch(report.batchId ?? "").items.every((i) => i.status === "open")).toBe(
      true,
    );
  });

  it("shows a batch as one group in the review walk", async () => {
    const w = learningWorld();
    const report = submit(w, THREE, { note: "Stack choices from the kickoff." });
    const owner = cli(w);
    expect(await runCli(["review"], owner.io)).toBe(0);
    const printed = owner.out.join("\n");
    expect(printed).toContain(report.batchId ?? "");
    expect(printed).toContain("Stack choices from the kickoff.");
  });
});
