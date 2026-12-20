import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "../src/safety/hash.js";
import { DB_FILENAME, openDb, type BrainDb } from "../src/storage/db.js";
import { privacyDelete } from "../src/storage/store.js";
import type { EntryPage, EntryRow, UiServer } from "../src/ui/types.js";
import { cleanup, testBrain, tmpDir, type TestBrain } from "./helpers.js";
import { authed, call, closeServers, secretFor, serve } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

interface Seeded {
  readonly id: string;
  readonly type?: "fact" | "decision" | "procedure" | "constraint" | "skill";
  readonly project?: string;
  readonly fact: string;
  readonly triggers?: readonly string[];
  readonly critical?: boolean;
  readonly sensitive?: boolean;
  readonly variantOf?: string;
  readonly supersededBy?: string;
}

/** A store with a shared project, a private one, and the given entries. */
function world(entries: readonly Seeded[]): TestBrain {
  const brain = testBrain();
  brain.service.seed({
    version: 1,
    projects: [
      { id: "shop", name: "Shop", root: tmpDir("pb-shop-") },
      { id: "vault", name: "Vault", root: tmpDir("pb-vault-"), visibility: "private" },
    ],
    entries: entries.map((e) => ({
      id: e.id,
      scope: "project",
      scopeKey: e.project ?? "shop",
      type: e.type ?? "fact",
      stability: "decision",
      critical: e.critical ?? false,
      sensitive: e.sensitive ?? false,
      triggers: e.triggers ?? [`trigger for ${e.id}`],
      fact: e.fact,
      ...(e.variantOf === undefined ? {} : { variantOf: e.variantOf }),
      ...(e.supersededBy === undefined
        ? {}
        : { status: "superseded" as const, supersededBy: e.supersededBy }),
    })),
  });
  return brain;
}

function withStore<T>(brain: TestBrain, work: (db: BrainDb) => T): T {
  const db = openDb(path.join(brain.storeDir, DB_FILENAME));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const sessions = new WeakMap<TestBrain, Promise<{ ui: UiServer; secret: string }>>();

/** One server per store, however many calls a test makes. */
function sessionOf(brain: TestBrain): Promise<{ ui: UiServer; secret: string }> {
  let found = sessions.get(brain);
  if (found === undefined) {
    found = serve(brain).then(async ({ ui }) => ({ ui, secret: await secretFor(ui) }));
    sessions.set(brain, found);
  }
  return found;
}

async function get(
  brain: TestBrain,
  url: string,
): Promise<{ status: number; body: unknown; text: string }> {
  const { ui, secret } = await sessionOf(brain);
  const reply = await call(ui.port, "GET", url, { headers: authed(ui, secret) });
  return { status: reply.status, body: reply.body, text: JSON.stringify(reply.body) };
}

interface List {
  rows: EntryRow[];
  page: number;
  pages: number;
  total: number;
}

interface Hits {
  rows: (EntryRow & { snippet: string | null })[];
  page: number;
  pages: number;
}

const SECRET = "marmalade";

async function getList(brain: TestBrain, url: string) {
  const r = await get(brain, url);
  return { ...r, body: r.body as List };
}
async function getHits(brain: TestBrain, url: string) {
  const r = await get(brain, url);
  return { ...r, body: r.body as Hits };
}
async function getPage(brain: TestBrain, url: string) {
  const r = await get(brain, url);
  return { ...r, body: r.body as EntryPage };
}
async function getError(brain: TestBrain, url: string) {
  const r = await get(brain, url);
  return { ...r, body: r.body as { error: string } };
}

describe("ui entry queries", () => {
  it("lists entries with filters and pages of 50", async () => {
    const many = Array.from({ length: 55 }, (_, i) => ({
      id: `bulk-${String(i).padStart(2, "0")}`,
      fact: `Bulk entry number ${String(i)} about packaging.`,
    }));
    const brain = world([
      ...many,
      { id: "rule-one", type: "constraint", fact: "Never ship on Fridays.", critical: true },
      { id: "old-one", fact: "An archived thing." },
      { id: "waiting-one", fact: "A learned thing nobody confirmed." },
    ]);
    withStore(brain, (db) => {
      db.sqlite.prepare("UPDATE entry SET state = 'archived' WHERE id = 'old-one'").run();
      db.sqlite
        .prepare(
          `INSERT INTO learn_write (entry_id, kind, at) VALUES ('waiting-one', 'new', '2026-01-01T00:00:00Z')`,
        )
        .run();
    });
    const { ui, secret } = await sessionOf(brain);
    const list = async (query: string): Promise<List> =>
      (await call(ui.port, "GET", `/api/entries${query}`, { headers: authed(ui, secret) }))
        .body as List;
    const first = await list("");
    expect([first.rows.length, first.page, first.pages, first.total]).toEqual([50, 1, 2, 58]);
    const second = await list("?page=2");
    expect([second.rows.length, second.page]).toEqual([8, 2]);
    expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(58);
    expect((await list("?type=constraint")).rows.map((r) => r.id)).toEqual(["rule-one"]);
    expect((await list("?critical=1")).rows.map((r) => r.id)).toEqual(["rule-one"]);
    expect((await list("?state=archived")).rows.map((r) => r.id)).toEqual(["old-one"]);
    expect((await list("?unconfirmed=1")).rows.map((r) => r.id)).toEqual(["waiting-one"]);
    expect((await list("?project=vault")).total).toBe(0);
    const waiting = (await list("?unconfirmed=1")).rows[0];
    expect(waiting).toMatchObject({ unconfirmed: true, state: "active", projectId: "shop" });
    expect((await list("?sort=kind")).rows[0]?.type).toBe("constraint");
  });

  it("a sensitive entry is listed with text null and never appears in search snippets", async () => {
    const brain = world([
      { id: "secret-one", fact: `The vault phrase is ${SECRET}.`, sensitive: true },
      { id: "plain-one", fact: "The depot uses plain pallets." },
    ]);
    const list = await getList(brain, "/api/entries");
    const row = list.body.rows.find((r) => r.id === "secret-one");
    expect(row).toMatchObject({ sensitive: true, text: null });
    expect(list.text).not.toContain(SECRET);
    const found = await getHits(brain, `/api/search/entries?q=${SECRET}`);
    expect(found.status).toBe(200);
    expect(found.body.rows.map((r) => r.id)).toEqual(["secret-one"]);
    expect(found.body.rows[0]).toMatchObject({ text: null, snippet: null });
    expect(found.text).not.toContain(SECRET);
    const plain = await getHits(brain, "/api/search/entries?q=pallets");
    expect(plain.body.rows[0]?.snippet).toContain("pallets");
  });

  it("the entry page of a sensitive entry carries no triggers, evidence pointers, decision or skill", async () => {
    const brain = world([
      {
        id: "secret-decision",
        type: "decision",
        fact: `We chose ${SECRET} for the vault.`,
        sensitive: true,
        triggers: ["vault phrase trigger"],
      },
      { id: "linker", fact: "Depends on the secret one.", triggers: ["linker trigger"] },
    ]);
    withStore(brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO evidence_reference (entry_id, kind, pointer, created_at)
           VALUES ('secret-decision', 'file', 'D:/private/vault-notes.md', '2026-01-01T00:00:00Z')`,
        )
        .run();
      db.sqlite
        .prepare(
          "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('linker', 'secret-decision')",
        )
        .run();
    });
    const page = await getPage(brain, "/api/entries/secret-decision");
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({
      sensitive: true,
      text: null,
      triggers: [],
      decision: null,
      skill: null,
      evidence: [{ kind: "file", pointer: null }],
    });
    expect(page.text).not.toContain(SECRET);
    expect(page.text).not.toContain("vault phrase trigger");
    expect(page.text).not.toContain("vault-notes");
    // The entry that depends on it names it only as a sensitive entry.
    const linked = await getPage(brain, "/api/entries/linker");
    expect(linked.body.dependsOn).toEqual([
      { id: "secret-decision", kind: "entry", label: "sensitive entry", sensitive: true },
    ]);
    expect(page.body.linkedFrom).toEqual([
      { id: "linker", kind: "entry", label: "Depends on the secret one." },
    ]);
  });

  it("reveal returns the text, a shownHash of it, and writes one entry.revealed audit row without the text", async () => {
    const brain = world([
      {
        id: "secret-one",
        fact: `The vault phrase is ${SECRET}.`,
        sensitive: true,
        triggers: ["vault phrase"],
      },
    ]);
    const { ui, secret } = await sessionOf(brain);
    const reply = await call(ui.port, "POST", "/api/entries/secret-one/reveal", {
      headers: authed(ui, secret),
      body: {},
    });
    expect(reply.status).toBe(200);
    const body = reply.body as { text: string; triggers: string[]; shownHash: string };
    expect(body.text).toBe(`The vault phrase is ${SECRET}.`);
    expect(body.triggers).toEqual(["vault phrase"]);
    expect(body.shownHash).toBe(sha256(body.text));
    const audit = withStore(brain, (db) =>
      db.sqlite
        .prepare("SELECT actor, subject, detail FROM audit_event WHERE kind = 'entry.revealed'")
        .all(),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor: "owner-ui", subject: "secret-one" });
    expect(JSON.parse(String(audit[0]?.["detail"]))).toEqual({ id: "secret-one" });
    expect(String(audit[0]?.["detail"])).not.toContain(SECRET);
    const missing = await call(ui.port, "POST", "/api/entries/nothing-here/reveal", {
      headers: authed(ui, secret),
      body: {},
    });
    expect(missing.status).toBe(404);
  });

  it("a private project's entries are listed with private true", async () => {
    const brain = world([
      { id: "hidden-one", project: "vault", fact: "Held in the private project." },
      { id: "open-one", fact: "Held in the shared project." },
    ]);
    const list = await getList(brain, "/api/entries");
    const flags = Object.fromEntries(list.body.rows.map((r) => [r.id, r.private]));
    expect(flags).toEqual({ "hidden-one": true, "open-one": false });
    const only = await getList(brain, "/api/entries?project=vault");
    expect(only.body.rows.map((r) => r.id)).toEqual(["hidden-one"]);
  });

  it("a tombstoned entry is not listed and its page is 404", async () => {
    const brain = world([
      { id: "gone-one", fact: "To be forgotten." },
      { id: "kept-one", fact: "To be kept." },
    ]);
    withStore(brain, (db) => {
      privacyDelete(db, "gone-one", "owner", "other");
    });
    const list = await getList(brain, "/api/entries");
    expect(list.body.rows.map((r) => r.id)).toEqual(["kept-one"]);
    const page = await getError(brain, "/api/entries/gone-one");
    expect([page.status, page.body]).toEqual([404, { error: "not-found" }]);
  });

  it("a superseded_by that names a deleted entry comes back as a Ref with missing true", async () => {
    const brain = world([
      { id: "newer-one", fact: "The newer text." },
      { id: "older-one", fact: "The older text.", supersededBy: "newer-one" },
    ]);
    withStore(brain, (db) => {
      privacyDelete(db, "newer-one", "owner", "other");
    });
    const page = await getPage(brain, "/api/entries/older-one");
    expect(page.status).toBe(200);
    expect(page.body.state).toBe("superseded");
    expect(page.body.replacedBy).toMatchObject({ id: "newer-one", kind: "entry", missing: true });
  });

  it("an entry page carries its links in both directions", async () => {
    const brain = world([
      { id: "base-one", fact: "The base entry." },
      { id: "variant-one", fact: "A variant of it.", variantOf: "base-one" },
      { id: "older-one", fact: "Replaced by the base.", supersededBy: "base-one" },
      { id: "needs-one", fact: "Needs the base." },
      { id: "argues-one", fact: "Argues with the base." },
    ]);
    withStore(brain, (db) => {
      db.sqlite
        .prepare(
          "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('needs-one', 'base-one')",
        )
        .run();
      db.sqlite
        .prepare(
          `INSERT INTO dispute (a_id, b_id, opened_at) VALUES ('base-one', 'argues-one', '2026-01-01T00:00:00Z')`,
        )
        .run();
      db.sqlite
        .prepare(
          `INSERT INTO evidence_reference (entry_id, kind, pointer, created_at)
           VALUES ('needs-one', 'entry', 'base-one', '2026-01-01T00:00:00Z')`,
        )
        .run();
    });
    const base = await getPage(brain, "/api/entries/base-one");
    expect(base.body.state).toBe("disputed");
    expect(base.body.replaces.map((r) => r.id)).toEqual(["older-one"]);
    expect(base.body.disputes.map((r) => r.id)).toEqual(["argues-one"]);
    expect(base.body.linkedFrom.map((r) => r.id).sort()).toEqual([
      "needs-one",
      "older-one",
      "variant-one",
    ]);
    expect(base.body.revisions).toHaveLength(1);
    const variant = await getPage(brain, "/api/entries/variant-one");
    expect(variant.body.variantOf).toMatchObject({ id: "base-one", label: "The base entry." });
    const needs = await getPage(brain, "/api/entries/needs-one");
    expect(needs.body.dependsOn.map((r) => r.id)).toEqual(["base-one"]);
    expect(needs.body.evidence).toMatchObject([
      { kind: "entry", pointer: "base-one", ref: { id: "base-one" } },
    ]);
  });

  it("an entry carries the host of the session that learned it, and sorts by host", async () => {
    const brain = world([
      { id: "plain-one", fact: "No session wrote this." },
      { id: "learned-one", fact: "A session learned this." },
    ]);
    withStore(brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO session (id, host, host_session_id, cwd, started_at, last_seen_at)
           VALUES ('sess-1', 'codex', 'h1', 'D:/x', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
        )
        .run();
      db.sqlite
        .prepare(
          `INSERT INTO learn_write (entry_id, kind, session_id, at)
           VALUES ('learned-one', 'new', 'sess-1', '2026-01-01T00:00:00Z')`,
        )
        .run();
    });
    const list = await getList(brain, "/api/entries?sort=host");
    expect(list.body.rows.map((r) => [r.id, r.source])).toEqual([
      ["learned-one", { host: "codex", sessionId: "sess-1" }],
      ["plain-one", { host: null, sessionId: null }],
    ]);
  });

  it("proposal back-links keep their ids, and dangling links are marked missing", async () => {
    const brain = world([
      { id: "target-one", fact: "The target entry." },
      { id: "gone-var", fact: "A variant that is forgotten." },
      { id: "gone-dep", fact: "A dependency that is forgotten." },
      { id: "gone-ev", fact: "An evidence target that is forgotten." },
      { id: "holder-one", fact: "Holds links.", variantOf: "gone-var" },
    ]);
    withStore(brain, (db) => {
      for (const n of [11, 12]) {
        db.sqlite
          .prepare(
            `INSERT INTO proposal (id, kind, payload, scope, source_class, origin, content_hash,
               token_hash, status, created_at)
             VALUES (?, 'new-entry', '{}', 'instance', 'stated', 'owner', 'h', 't', 'open',
               '2026-01-01T00:00:00Z')`,
          )
          .run(n);
        db.sqlite
          .prepare(
            `INSERT INTO evidence_reference (proposal_id, kind, pointer, created_at)
             VALUES (?, 'entry', 'target-one', '2026-01-01T00:00:00Z')`,
          )
          .run(n);
      }
      db.sqlite
        .prepare(
          "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('holder-one', 'gone-dep')",
        )
        .run();
      db.sqlite
        .prepare(
          `INSERT INTO evidence_reference (entry_id, kind, pointer, created_at)
           VALUES ('holder-one', 'entry', 'gone-ev', '2026-01-01T00:00:00Z')`,
        )
        .run();
      // A privacy delete removes dependency links itself, so this one is only marked deleted.
      db.sqlite.prepare("UPDATE entry SET state = 'deleted' WHERE id = 'gone-dep'").run();
      for (const id of ["gone-var", "gone-ev"]) privacyDelete(db, id, "owner", "other");
    });
    const target = await getPage(brain, "/api/entries/target-one");
    expect(target.body.linkedFrom.map((r) => [r.kind, r.id, r.label])).toEqual([
      ["proposal", "11", "proposal p11"],
      ["proposal", "12", "proposal p12"],
    ]);
    const holder = await getPage(brain, "/api/entries/holder-one");
    expect(holder.body.variantOf).toMatchObject({ id: "gone-var", missing: true });
    expect(holder.body.dependsOn).toMatchObject([{ id: "gone-dep", missing: true }]);
    expect(holder.body.evidence).toMatchObject([
      { kind: "entry", pointer: "gone-ev", ref: { id: "gone-ev", missing: true } },
    ]);
  });

  it("reveal of a tombstoned entry is refused with 404 and writes no audit row", async () => {
    const brain = world([{ id: "gone-one", fact: "To be forgotten." }]);
    withStore(brain, (db) => {
      privacyDelete(db, "gone-one", "owner", "other");
    });
    const { ui, secret } = await sessionOf(brain);
    const reply = await call(ui.port, "POST", "/api/entries/gone-one/reveal", {
      headers: authed(ui, secret),
      body: {},
    });
    expect(reply.status).toBe(404);
    const n = withStore(brain, (db) =>
      db.sqlite
        .prepare("SELECT COUNT(*) AS n FROM audit_event WHERE kind = 'entry.revealed'")
        .get(),
    );
    expect(n?.["n"]).toBe(0);
  });

  it.each(['"unbalanced', "a AND", "foo*", "-x", "NEAR(", ""])(
    "search %j does not throw",
    async (q) => {
      const brain = world([{ id: "plain-one", fact: "Some plain words here." }]);
      const found = await getHits(brain, `/api/search/entries?q=${encodeURIComponent(q)}`);
      expect(found.status).toBe(200);
      expect(Array.isArray(found.body.rows)).toBe(true);
    },
  );

  it("search is not capped at 8", async () => {
    const brain = world(
      Array.from({ length: 12 }, (_, i) => ({
        id: `fruit-${String(i)}`,
        fact: `Pomegranate batch ${String(i)} was logged.`,
      })),
    );
    const found = await getHits(brain, "/api/search/entries?q=pomegranate");
    expect(found.body.rows).toHaveLength(12);
    expect([found.body.page, found.body.pages]).toEqual([1, 1]);
  });
});
