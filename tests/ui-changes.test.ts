import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarkResult } from "../src/domain/learning.js";
import { createEntry, reviseEntry } from "../src/storage/store.js";
import { sha256 } from "../src/safety/hash.js";
import { CHANGE_ACTIONS, type ChangeAction } from "../src/ui/changes.js";
import { cleanup } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";
import { authed, call, closeServers, get, sessionOf } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const ALL_ACTIONS = [...CHANGE_ACTIONS];

interface Previewed {
  shown: string;
  shownHash: string;
  warning: string | null;
  sensitive: boolean;
}

function query(action: string, target: string, args: Record<string, unknown>): string {
  const q = new URLSearchParams({ action, target });
  for (const [key, value] of Object.entries(args)) {
    if (key === "evidence") {
      const e = value as { kind: string; pointer: string };
      q.set("evidenceKind", e.kind);
      q.set("evidencePointer", e.pointer);
    } else q.set(key, String(value));
  }
  return `/api/changes/preview?${q.toString()}`;
}

async function preview(
  w: LearningWorld,
  action: string,
  target: string,
  args: Record<string, unknown> = {},
) {
  const { ui, secret } = await sessionOf(w);
  const reply = await call(ui.port, "GET", query(action, target, args), {
    headers: authed(ui, secret),
  });
  return { status: reply.status, body: reply.body as Previewed };
}

async function post(w: LearningWorld, body: unknown, withSecret = true) {
  const { ui, secret } = await sessionOf(w);
  const headers = withSecret ? authed(ui, secret) : { host: `127.0.0.1:${String(ui.port)}` };
  return call(ui.port, "POST", "/api/changes", { headers, body });
}

/** Preview, then confirm with the hash the preview gave. */
async function change(
  w: LearningWorld,
  action: string,
  target: string,
  args: Record<string, unknown> = {},
) {
  const shown = await preview(w, action, target, args);
  expect(shown.status).toBe(200);
  return post(w, { action, target, args, shownHash: shown.body.shownHash });
}

function audits(w: LearningWorld, after = 0): { id: number; actor: string; kind: string }[] {
  return w.withDb((db) =>
    db.sqlite
      .prepare("SELECT id, actor, kind FROM audit_event WHERE id > ? ORDER BY id")
      .all(after)
      .map((r) => ({ id: Number(r["id"]), actor: String(r["actor"]), kind: String(r["kind"]) })),
  );
}

const lastAudit = (w: LearningWorld): number => audits(w).at(-1)?.id ?? 0;

function harmItem(w: LearningWorld, entryId = "shop-deploy"): number {
  const result: MarkResult = w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("marker"),
    entryId,
    kind: "harmful",
    severity: 2,
    reason: "Following it broke the build.",
  });
  if (result.outcome === "refused" || result.reviewItemId === null) throw new Error("no item");
  return result.reviewItemId;
}

interface Setup {
  target: string;
  args: Record<string, unknown>;
}

/** The state each action needs, and the call that makes it. */
function setup(w: LearningWorld, action: ChangeAction): Setup {
  const proposal = (text: string) => queuedId(w.propose(text, { triggers: [text.slice(0, 20)] }));
  switch (action) {
    case "approve":
      return { target: String(proposal("A brand new fact about gaskets.")), args: {} };
    case "reject":
      return { target: String(proposal("Another new fact about washers.")), args: {} };
    case "undo": {
      const id = proposal("A fact to approve then undo, about seals.");
      w.service.ownerDecide({ id, action: "approve" });
      return { target: String(id), args: {} };
    }
    case "mark":
      return { target: "shop-deploy", args: { kind: "helpful" } };
    case "confirm":
    case "contradict":
      return { target: "shop-deploy", args: {} };
    case "archive":
      return { target: "depot-pallets", args: {} };
    case "dispute":
      return { target: "shop-deploy", args: { other: "shop-ledger" } };
    case "settle":
      w.service.openDispute({ first: "shop-deploy", second: "shop-ledger" });
      return { target: "shop-deploy", args: { loser: "shop-ledger" } };
    case "reinstate":
      w.service.archiveEntry({ id: "depot-pallets" });
      return { target: "depot-pallets", args: {} };
    case "close":
      return { target: String(harmItem(w)), args: { outcome: "restored" } };
    case "verify": {
      const id = queuedId(
        w.propose("The export crashes on an empty table.", {
          session: "poster",
          sourceClass: "observed",
          triggers: ["export crash"],
        }),
      );
      return { target: String(id), args: { evidence: { kind: "file", pointer: "export.ts" } } };
    }
  }
}

describe("the change route", () => {
  it.each(ALL_ACTIONS)(
    "%s calls its owner method and the audit row says owner-ui",
    async (action) => {
      const w = learningWorld();
      const { target, args } = setup(w, action);
      const before = lastAudit(w);
      const reply = await change(w, action, target, args);
      expect(reply.status).toBe(200);
      const rows = audits(w, before);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.some((r) => r.actor === "owner-ui")).toBe(true);
      expect(rows.filter((r) => r.actor === "owner-cli" || r.actor === "owner")).toEqual([]);
    },
  );

  it("approve through the UI leaves proposal.decided_by as owner-cli", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    expect((await change(w, "approve", target)).status).toBe(200);
    const row = w.withDb((db) =>
      db.sqlite.prepare("SELECT status, decided_by FROM proposal WHERE id = ?").get(Number(target)),
    );
    expect(row).toMatchObject({ status: "approved", decided_by: "owner-cli" });
    const settled = w.withDb((db) =>
      db.sqlite
        .prepare("SELECT settled_by FROM review_item WHERE proposal_id = ?")
        .get(Number(target)),
    );
    expect(settled?.["settled_by"]).toBe("owner-cli");
  });

  it("the CLI path still writes owner-cli audit rows", () => {
    const w = learningWorld();
    const before = lastAudit(w);
    const id = queuedId(w.propose("A fact the terminal approves, about nuts."));
    w.service.ownerDecide({ id, action: "approve" });
    w.service.archiveEntry({ id: "depot-pallets" });
    const rows = audits(w, before).filter(
      (r) => r.kind === "proposal.approved" || r.kind === "entry.archived",
    );
    expect(rows.map((r) => r.actor)).toEqual(["owner-cli", "owner-cli"]);
    expect(audits(w, before).some((r) => r.actor === "owner-ui")).toBe(false);
  });

  it("a wrong shownHash is refused with 409 and nothing changes", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    const before = lastAudit(w);
    const reply = await post(w, {
      action: "approve",
      target,
      args: {},
      shownHash: sha256("something else"),
    });
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual({ error: "shown-mismatch" });
    expect(audits(w, before)).toEqual([]);
    const row = w.withDb((db) =>
      db.sqlite.prepare("SELECT status FROM proposal WHERE id = ?").get(Number(target)),
    );
    expect(row?.["status"]).toBe("open");
  });

  it("the proposal text changing between preview and POST is refused", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    const shown = await preview(w, "approve", target);
    // Another process answers the same proposal before the owner confirms.
    w.service.ownerDecide({ id: Number(target), action: "reject" });
    const before = lastAudit(w);
    const reply = await post(w, {
      action: "approve",
      target,
      args: {},
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(409);
    expect(audits(w, before)).toEqual([]);
  });

  it("an entry revised after the preview is refused", async () => {
    const w = learningWorld();
    const shown = await preview(w, "archive", "depot-pallets");
    w.service.archiveEntry({ id: "depot-pallets" });
    w.service.reinstate({ id: "depot-pallets" });
    w.withDb((db) => {
      reviseEntry(db, "depot-pallets", 1, { text: "Pallets are now 1100 wide." }, "wider", "owner");
    });
    const reply = await post(w, {
      action: "archive",
      target: "depot-pallets",
      args: {},
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(409);
  });

  describe("a sensitive entry", () => {
    function sensitiveWorld() {
      const w = learningWorld();
      w.service.seed({
        version: 1,
        projects: [],
        entries: [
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
      return w;
    }

    it("cannot be archived with the placeholder hash", async () => {
      const w = sensitiveWorld();
      const shown = await preview(w, "archive", "shop-secret");
      expect(shown.body).toMatchObject({ sensitive: true, shownHash: "" });
      expect(shown.body.shown).toContain("sensitive entry");
      expect(shown.body.shown).not.toContain("marmalade");
      for (const hash of ["", sha256(shown.body.shown)]) {
        const reply = await post(w, {
          action: "archive",
          target: "shop-secret",
          args: {},
          shownHash: hash,
        });
        expect(reply.status).toBe(409);
      }
      expect(
        w.withDb((db) =>
          db.sqlite.prepare("SELECT state FROM entry WHERE id = 'shop-secret'").get(),
        ),
      ).toMatchObject({ state: "active" });
    });

    /** What the page computes after a reveal: the hash binds the reveal to this one confirm text. */
    async function bound(
      w: LearningWorld,
      action: string,
      target: string,
      args: Record<string, unknown> = {},
    ): Promise<{ hash: string; reveal: string }> {
      const { ui, secret } = await sessionOf(w);
      const revealed = await call(ui.port, "POST", `/api/entries/${target}/reveal`, {
        headers: authed(ui, secret),
        body: {},
      });
      const reveal = (revealed.body as { shownHash: string }).shownHash;
      const shown = await preview(w, action, target, args);
      return { hash: sha256(`${shown.body.shown}\n${reveal}`), reveal };
    }

    const stateOf = (w: LearningWorld) =>
      w.withDb((db) => db.sqlite.prepare("SELECT state FROM entry WHERE id = 'shop-secret'").get());

    it("cannot be changed with the reveal hash alone", async () => {
      const w = sensitiveWorld();
      const { reveal } = await bound(w, "archive", "shop-secret");
      const reply = await post(w, {
        action: "archive",
        target: "shop-secret",
        args: {},
        shownHash: reveal,
      });
      expect(reply.status).toBe(409);
      expect(stateOf(w)).toMatchObject({ state: "active" });
    });

    it("cannot use the hash bound to another action or other args", async () => {
      const w = sensitiveWorld();
      const confirmHash = (await bound(w, "confirm", "shop-secret")).hash;
      const before = lastAudit(w);
      const other = await post(w, {
        action: "archive",
        target: "shop-secret",
        args: {},
        shownHash: confirmHash,
      });
      expect(other.status).toBe(409);
      const archiveHash = (await bound(w, "archive", "shop-secret")).hash;
      const args = await post(w, {
        action: "archive",
        target: "shop-secret",
        args: { block: true },
        shownHash: archiveHash,
      });
      expect(args.status).toBe(409);
      expect(stateOf(w)).toMatchObject({ state: "active" });
      expect(audits(w, before).filter((r) => r.kind !== "entry.revealed")).toEqual([]);
    });

    it("can be archived with the hash bound to the reveal and this action", async () => {
      const w = sensitiveWorld();
      const { hash } = await bound(w, "archive", "shop-secret");
      const reply = await post(w, {
        action: "archive",
        target: "shop-secret",
        args: {},
        shownHash: hash,
      });
      expect(reply.status).toBe(200);
      expect(stateOf(w)).toMatchObject({ state: "archived" });
    });
  });

  it("forget, delete-session and unknown actions are 400", async () => {
    const w = learningWorld();
    const before = lastAudit(w);
    for (const action of ["forget", "delete-session", "deleteSession", "nothing", "", 7]) {
      const reply = await post(w, { action, target: "shop-deploy", args: {}, shownHash: "x" });
      expect(reply.status).toBe(400);
    }
    const reply = await preview(w, "forget", "shop-deploy");
    expect(reply.status).toBe(400);
    expect(audits(w, before)).toEqual([]);
    expect(
      w.withDb((db) => db.sqlite.prepare("SELECT state FROM entry WHERE id = 'shop-deploy'").get()),
    ).toMatchObject({ state: "active" });
  });

  it("a change without the secret is 401 and nothing changes", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    const shown = await preview(w, "approve", target);
    const before = lastAudit(w);
    const reply = await post(
      w,
      { action: "approve", target, args: {}, shownHash: shown.body.shownHash },
      false,
    );
    expect(reply.status).toBe(401);
    expect(audits(w, before)).toEqual([]);
  });

  it("the preview of an archive that orphans a critical rule carries the link warning", async () => {
    const w = learningWorld();
    w.withDb((db) => {
      createEntry(db, {
        id: "way",
        scope: "project",
        scopeKey: "shop",
        type: "procedure",
        text: "Deploy by hand.",
        triggers: ["hand deploy"],
        stability: "decision",
      });
      createEntry(db, {
        id: "rule",
        scope: "project",
        scopeKey: "shop",
        type: "constraint",
        text: "Never deploy on Friday.",
        triggers: ["friday deploy"],
        stability: "decision",
        critical: true,
        variantOf: "way",
      });
    });
    const expected = w.service.linkWarning({ action: "archive", entryId: "way" });
    expect(expected).toContain("rule");
    const reply = await preview(w, "archive", "way");
    expect(reply.body.warning).toBe(expected);
    expect((await preview(w, "archive", "depot-pallets")).body.warning).toBeNull();
  });

  it("refusals from the owner method come back as 422 refused", async () => {
    const w = learningWorld();
    w.service.archiveEntry({ id: "depot-pallets" });
    const reply = await change(w, "archive", "depot-pallets");
    expect(reply.status).toBe(422);
    expect((reply.body as { error: string }).error).toBe("refused");
  });

  it("recomputes the confirm text inside the write, not only before it", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    const shown = await preview(w, "approve", target);
    const real = w.service.ownerDecide.bind(w.service);
    const calls: unknown[] = [];
    // The proposal is settled elsewhere after the route has accepted the hash, before the write.
    const spy = vi.spyOn(w.service, "ownerDecide").mockImplementation((request, via) => {
      calls.push(via);
      real({ id: request.id, action: "reject" });
      return real(request, via);
    });
    const before = lastAudit(w);
    const reply = await post(w, {
      action: "approve",
      target,
      args: {},
      shownHash: shown.body.shownHash,
    });
    spy.mockRestore();
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual({ error: "shown-mismatch" });
    // The guard travelled with the call, to run on the write handle.
    expect(calls).toHaveLength(1);
    expect(typeof (calls[0] as { guard?: unknown }).guard).toBe("function");
    expect(audits(w, before).filter((r) => r.kind === "proposal.approved")).toEqual([]);
    const row = w.withDb((db) =>
      db.sqlite.prepare("SELECT status FROM proposal WHERE id = ?").get(Number(target)),
    );
    expect(row?.["status"]).toBe("rejected");
  });

  it("puts every arg that will be stored into the confirm text and the hash", async () => {
    const w = learningWorld();
    const { target } = setup(w, "approve");
    const shown = await preview(w, "approve", target, { reason: "looks right", confidence: 4 });
    expect(shown.body.shown).toContain("looks right");
    expect(shown.body.shown).toContain("4");
    const before = lastAudit(w);
    const reply = await post(w, {
      action: "approve",
      target,
      args: { reason: "something else", confidence: 4 },
      shownHash: shown.body.shownHash,
    });
    expect(reply.status).toBe(409);
    expect(audits(w, before)).toEqual([]);
    const marked = await preview(w, "mark", "shop-deploy", { kind: "helpful", reason: "worked" });
    expect(marked.body.shown).toContain("worked");
    const item = setup(w, "close");
    const closing = await preview(w, "close", item.target, { outcome: "restored", reason: "fine" });
    expect(closing.body.shown).toContain("fine");
    const rejecting = await preview(w, "reject", setup(w, "reject").target, { reason: "dull" });
    expect(rejecting.body.shown).toContain("dull");
  });

  it("answers a failure that is not a known refusal as 500 internal, without its text", async () => {
    const w = learningWorld();
    const spy = vi.spyOn(w.service, "archiveEntry").mockImplementation(() => {
      throw new Error("path C:/secret/place exploded");
    });
    const shown = await preview(w, "archive", "depot-pallets");
    const reply = await post(w, {
      action: "archive",
      target: "depot-pallets",
      args: {},
      shownHash: shown.body.shownHash,
    });
    spy.mockRestore();
    expect(reply.status).toBe(500);
    expect(reply.body).toEqual({ error: "internal" });
  });

  it("refuses an entry target that is not an id with 400", async () => {
    const w = learningWorld();
    const long = "x".repeat(201);
    expect((await preview(w, "archive", long)).status).toBe(400);
    expect((await preview(w, "dispute", "shop-deploy", { other: long })).status).toBe(400);
    const reply = await post(w, {
      action: "mark",
      target: long,
      args: { kind: "helpful" },
      shownHash: "a",
    });
    expect(reply.status).toBe(400);
    expect(reply.body).toEqual({ error: "bad-request" });
  });
});

describe("the preview of a sensitive proposal", () => {
  const WORDS = "marmalade-words";
  const TRIGGER = "marmalade-trigger";
  const REASON = "marmalade-reason";

  function secretProposal(w: LearningWorld): string {
    return String(
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp("secretive"),
          input: {
            kind: "new-entry",
            sourceClass: "stated",
            reason: `because ${REASON}`,
            entry: {
              type: "fact",
              text: `The code is ${WORDS}.`,
              triggers: [TRIGGER],
              sensitive: true,
            },
          },
        }),
      ),
    );
  }

  for (const action of ["approve", "reject"] as const) {
    it(`shows no secret word on ${action}, and still decides blind`, async () => {
      const w = learningWorld();
      const target = secretProposal(w);
      const shown = await preview(w, action, target);
      expect(shown.status).toBe(200);
      expect(shown.body.sensitive).toBe(true);
      for (const secret of [WORDS, TRIGGER, REASON]) {
        expect(shown.body.shown).not.toContain(secret);
      }
      expect(shown.body.shown).toContain("sensitive entry");
      expect(shown.body.shownHash).not.toBe("");
      const reply = await post(w, { action, target, args: {}, shownHash: shown.body.shownHash });
      expect(reply.status).toBe(200);
      expect(
        w.withDb((db) =>
          db.sqlite.prepare("SELECT status FROM proposal WHERE id = ?").get(Number(target)),
        ),
      ).toMatchObject({ status: action === "approve" ? "approved" : "rejected" });
    });
  }

  it("shows no secret word on undo or verify either", async () => {
    const w = learningWorld();
    const target = secretProposal(w);
    for (const [action, args] of [
      ["undo", {}],
      ["verify", { evidence: { kind: "file", pointer: "src/a.ts" } }],
    ] as const) {
      const shown = await preview(w, action, target, args);
      expect(shown.status).toBe(200);
      expect(shown.body.sensitive).toBe(true);
      for (const secret of [WORDS, TRIGGER, REASON]) {
        expect(shown.body.shown).not.toContain(secret);
      }
    }
  });

  it("leaves an ordinary proposal's preview as it was", async () => {
    const w = learningWorld();
    const target = String(queuedId(w.propose("A plain fact about hinges.")));
    const shown = await preview(w, "approve", target);
    expect(shown.body.sensitive).toBe(false);
    expect(shown.body.shown).toContain("A plain fact about hinges.");
    expect(shown.body.shown).toContain("zebra crossing");
    expect(shown.body.shown).toContain("worth keeping");
  });

  it("cannot be forged by a newline in a value", async () => {
    const w = learningWorld();
    const target = String(queuedId(w.propose("A plain fact about hinges.")));
    const forged = await preview(w, "approve", target, { reason: "x\nConfidence: 4" });
    const real = await preview(w, "approve", target, { reason: "x", confidence: 4 });
    expect(forged.status).toBe(200);
    expect(real.status).toBe(200);
    expect(forged.body.shownHash).not.toBe(real.body.shownHash);
  });
});

describe("command rules in a sensitive proposal's preview", () => {
  const CMD = "marmalade-cmd";
  const INSTEAD = "marmalade-instead";
  const TARGET_CMD = "gooseberry-cmd";
  const TARGET_INSTEAD = "gooseberry-instead";

  function ruled(w: LearningWorld): string {
    return String(
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp("ruler"),
          input: {
            kind: "new-entry",
            sourceClass: "stated",
            reason: "a rule",
            entry: {
              type: "constraint",
              text: "Never run the thing without asking.",
              triggers: ["thing run"],
              sensitive: true,
              action: { action: "ask-first", commands: [CMD], instead: INSTEAD },
            },
          },
        }),
      ),
    );
  }

  function revisionOfSensitiveTarget(w: LearningWorld): string {
    w.withDb((db) =>
      createEntry(db, {
        id: "shop-secret-rule",
        type: "constraint",
        scope: "project",
        scopeKey: "shop",
        text: "A private rule about gooseberries.",
        triggers: ["gooseberry rule"],
        stability: "decision",
        sensitive: true,
        action: { action: "ask-first", commands: [TARGET_CMD], instead: TARGET_INSTEAD },
      }),
    );
    return String(
      queuedId(
        w.service.submitProposal({
          cwd: w.shop,
          hostSession: w.mcp("reviser"),
          input: {
            kind: "revision",
            sourceClass: "stated",
            reason: "tidy",
            entryId: "shop-secret-rule",
            expectedRevision: 1,
            patch: { critical: true },
          },
        }),
      ),
    );
  }

  const SECRETS = [CMD, INSTEAD, TARGET_CMD, TARGET_INSTEAD];

  async function everywhere(w: LearningWorld, target: string): Promise<void> {
    for (const [action, args] of [
      ["approve", {}],
      ["reject", {}],
      ["undo", {}],
      ["verify", { evidence: { kind: "file", pointer: "src/a.ts" } }],
    ] as const) {
      const shown = await preview(w, action, target, args);
      expect(shown.status).toBe(200);
      expect(shown.body.sensitive).toBe(true);
      for (const secret of SECRETS) expect(shown.body.shown).not.toContain(secret);
    }
    const queue = await get<{ rows: { id: number; proposalId: number | null }[] }>(
      w,
      "/api/review",
    );
    const bodies = [JSON.stringify(queue.body)];
    for (const item of queue.body.rows) {
      bodies.push(JSON.stringify((await get(w, `/api/review/${String(item.id)}`)).body));
    }
    for (const text of bodies) for (const secret of SECRETS) expect(text).not.toContain(secret);
  }

  it("hides the rule a sensitive proposal carries", async () => {
    const w = learningWorld();
    await everywhere(w, ruled(w));
  });

  it("hides the rule of a sensitive target entry", async () => {
    const w = learningWorld();
    await everywhere(w, revisionOfSensitiveTarget(w));
    const page = await get(w, "/api/entries/shop-secret-rule");
    expect(page.status).toBe(200);
    for (const secret of SECRETS) expect(JSON.stringify(page.body)).not.toContain(secret);
  });
});
