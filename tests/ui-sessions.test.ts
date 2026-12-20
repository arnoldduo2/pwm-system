import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "../src/safety/hash.js";
import { DB_FILENAME } from "../src/storage/db.js";
import { privacyDelete } from "../src/storage/store.js";
import type { DocumentRow, RecordPage, RecordRow, SessionRow } from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { closeServers, get, sessionOf, withStore, world, type Page } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

describe("ui sessions", () => {
  it("lists more than 20 sessions across pages", async () => {
    const w = world();
    for (let i = 0; i < 60; i++) w.open(`s${String(i)}`, w.shop);
    const one = await get<Page<SessionRow>>(w.brain, "/api/sessions");
    expect(one.body.total).toBe(60);
    expect(one.body.pages).toBe(2);
    expect(one.body.rows).toHaveLength(50);
    const two = await get<Page<SessionRow>>(w.brain, "/api/sessions?page=2");
    expect(two.body.rows).toHaveLength(10);
  });

  it("session rows carry no host session id, cwd or transcript pointer", async () => {
    const w = world();
    const id = w.open("host-secret-id", path.join(w.shop, "src"));
    const list = await get<Page<SessionRow>>(w.brain, "/api/sessions");
    expect(list.body.rows[0]?.id).toBe(id);
    const detail = await get<unknown>(w.brain, `/api/sessions/${id}`);
    for (const text of [JSON.stringify(list.body), JSON.stringify(detail.body)]) {
      expect(text).not.toContain("host-secret-id");
      expect(text).not.toContain(w.shop);
      expect(text).not.toContain("hostSessionId");
      expect(text).not.toContain("cwd");
      expect(text).not.toContain("transcriptPointer");
    }
  });

  it("shows a private project's sessions and the latest checkpoint and record count", async () => {
    const w = world();
    const id = w.open("a", w.vault);
    w.brain.service.reportCheckpoint({
      cwd: w.vault,
      session: id,
      kind: "progress",
      summary: "Halfway through the migration.",
    });
    w.brain.service.saveSessionRecord({ cwd: w.vault, session: id, title: "A stretch" });
    const list = await get<Page<SessionRow>>(w.brain, "/api/sessions?project=vault");
    expect(list.body.rows).toEqual([
      expect.objectContaining({
        id,
        projectId: "vault",
        records: 1,
        latest: { kind: "progress", summary: "Halfway through the migration." },
      }),
    ]);
  });

  it("filters sessions by host and date range", async () => {
    const w = world();
    const a = w.open("a", w.shop, "claude-code");
    const b = w.open("b", w.shop, "opencode");
    const all = await get<Page<SessionRow>>(w.brain, "/api/sessions");
    expect(all.body.total).toBe(2);
    const byHost = await get<Page<SessionRow>>(w.brain, "/api/sessions?host=opencode");
    expect(byHost.body.rows.map((r) => r.id)).toEqual([b]);
    const day = new Date().toISOString().slice(0, 10);
    const inRange = await get<Page<SessionRow>>(w.brain, `/api/sessions?from=${day}&to=${day}`);
    expect(inRange.body.rows.map((r) => r.id).sort()).toEqual([a, b].sort());
    const before = await get<Page<SessionRow>>(w.brain, "/api/sessions?to=2000-01-01");
    expect(before.body.rows).toEqual([]);
    const after = await get<Page<SessionRow>>(w.brain, "/api/sessions?from=2999-01-01");
    expect(after.body.rows).toEqual([]);
  });

  it("finds a record by a word in its title", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "Checkout rework" });
    const found = await get<{ rows: (RecordRow & { snippet: string; host: string })[] }>(
      w.brain,
      "/api/search/sessions?q=checkout",
    );
    expect(found.body.rows.map((r) => r.title)).toEqual(["Checkout rework"]);
    expect(found.body.rows[0]?.host).toBe("claude-code");
  });

  it("finds a record by a word in its body", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session: id,
      title: "A stretch",
      achieved: ["Moved cart totals to integer cents"],
    });
    const found = await get<{ rows: (RecordRow & { snippet: string })[] }>(
      w.brain,
      "/api/search/sessions?q=integer",
    );
    expect(found.body.rows).toHaveLength(1);
    expect(found.body.rows[0]?.snippet).toContain("integer");
    const scoped = await get<{ rows: RecordRow[] }>(
      w.brain,
      "/api/search/sessions?q=integer&project=vault",
    );
    expect(scoped.body.rows).toEqual([]);
  });

  it.each(['"unbalanced', "a AND", "foo*", "-x", "", "   "])(
    "session search %j does not throw",
    async (q) => {
      const w = world();
      const id = w.open("a", w.shop);
      w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "foo and x" });
      const found = await get<{ rows: unknown[] }>(
        w.brain,
        `/api/search/sessions?q=${encodeURIComponent(q)}`,
      );
      expect(found.status).toBe(200);
      expect(Array.isArray(found.body.rows)).toBe(true);
    },
  );

  it("a record body naming a deleted entry or an untracked document returns missing refs", async () => {
    const w = world();
    const tracked = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    const id = w.open("a", w.shop);
    const { record } = w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session: id,
      title: "Names things",
      entries: ["shop-cents", "shop-secret", "shop-gone"],
      artifacts: [tracked.id],
    });
    const page = await get<RecordPage>(w.brain, `/api/records/${record.id}`);
    expect(page.status).toBe(200);
    expect(page.body.body.documents[0]?.missing).toBeUndefined();
    withStore(w.brain, (db) => {
      db.sqlite.prepare("DELETE FROM artifact_version WHERE artifact_id = ?").run(tracked.id);
      db.sqlite.prepare("DELETE FROM artifact_fts WHERE artifact_id = ?").run(tracked.id);
      db.sqlite.prepare("DELETE FROM artifact WHERE id = ?").run(tracked.id);
      db.sqlite.prepare("UPDATE entry SET state = 'deleted' WHERE id = 'shop-gone'").run();
    });
    const after = await get<RecordPage>(w.brain, `/api/records/${record.id}`);
    const entries = Object.fromEntries(after.body.body.entries.map((r) => [r.id, r]));
    expect(entries["shop-cents"]?.missing).toBeUndefined();
    expect(entries["shop-secret"]?.label).toBe("sensitive entry");
    expect(entries["shop-gone"]?.missing).toBe(true);
    expect(after.body.body.documents).toEqual([
      expect.objectContaining({ id: tracked.id, kind: "document", missing: true }),
    ]);
    expect(JSON.stringify(after.body)).not.toContain("marmalade");
  });

  it("a tombstoned entry in a record body is marked missing", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    const { record } = w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session: id,
      title: "Names a forgotten entry",
      entries: ["shop-cents"],
    });
    withStore(w.brain, (db) => {
      privacyDelete(db, "shop-cents", "owner", "other");
    });
    const page = await get<RecordPage>(w.brain, `/api/records/${record.id}`);
    expect(page.body.body.entries[0]).toMatchObject({ id: "shop-cents", missing: true });
  });

  it("an unknown session or record is 404", async () => {
    const w = world();
    expect((await get<unknown>(w.brain, "/api/sessions/ses-000000000000")).status).toBe(404);
    expect((await get<unknown>(w.brain, "/api/records/rec-nope")).status).toBe(404);
    expect((await get<unknown>(w.brain, "/api/documents/nope")).status).toBe(404);
  });
});

describe("ui documents", () => {
  it("lists documents and shows one with its versions, sessions and content", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    const tracked = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session: id,
      title: "Used the plan",
      artifacts: [tracked.id],
    });
    const list = await get<Page<DocumentRow>>(w.brain, "/api/documents?project=shop");
    expect(list.body.rows).toEqual([
      expect.objectContaining({ id: tracked.id, kind: "plan", projectId: "shop", versions: 1 }),
    ]);
    const detail = await get<{
      document: DocumentRow;
      versions: { version: number }[];
      sessions: { id: string; kind: string }[];
      content: string | null;
    }>(w.brain, `/api/documents/${tracked.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.versions.map((v) => v.version)).toEqual([1]);
    expect(detail.body.sessions.map((s) => s.id)).toContain(id);
    expect(detail.body.content).toContain("immutable revisions");
    const none = await get<Page<DocumentRow>>(w.brain, "/api/documents?project=vault");
    expect(none.body.rows).toEqual([]);
  });

  it("content is null when the file is gone and no copy is kept", async () => {
    const w = world();
    const tracked = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    withStore(w.brain, (db) => {
      db.sqlite.prepare("UPDATE artifact SET status = 'pointer-only' WHERE id = ?").run(tracked.id);
    });
    const detail = await get<{ content: string | null }>(w.brain, `/api/documents/${tracked.id}`);
    expect(detail.body.content).toBeNull();
  });

  it("reading a document writes nothing: row counts and the store file are unchanged", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    const tracked = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session: id,
      title: "Used the plan",
      artifacts: [tracked.id],
    });
    await sessionOf(w.brain);
    const file = path.join(w.brain.storeDir, DB_FILENAME);
    const counts = (): Record<string, number> =>
      withStore(w.brain, (db) => {
        const found: Record<string, number> = {};
        const tables = db.sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map((r) => String(r["name"]));
        for (const name of tables) {
          found[name] = Number(
            db.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()?.["n"],
          );
        }
        return found;
      });
    const before = { counts: counts(), hash: sha256(fs.readFileSync(file).toString("base64")) };
    for (const url of [
      `/api/documents/${tracked.id}`,
      "/api/documents",
      `/api/sessions/${id}`,
      "/api/sessions",
      "/api/search/sessions?q=plan",
    ]) {
      expect((await get<unknown>(w.brain, url)).status).toBe(200);
    }
    expect(counts()).toEqual(before.counts);
    expect(sha256(fs.readFileSync(file).toString("base64"))).toBe(before.hash);
  });
});

describe("ui session titles", () => {
  const setStart = (w: ReturnType<typeof world>, id: string, at: string): void => {
    withStore(w.brain, (db) => {
      db.sqlite.prepare("UPDATE session SET started_at = ? WHERE id = ?").run(at, id);
    });
  };

  it("titles a session by its newest record, on the list and the page", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    const other = w.open("b", w.shop);
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "First stretch" });
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "Second stretch" });
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: other, title: "Elsewhere" });
    const list = await get<Page<SessionRow>>(w.brain, "/api/sessions");
    expect(list.body.rows.find((r) => r.id === id)?.title).toBe("Second stretch");
    expect(list.body.rows.find((r) => r.id === other)?.title).toBe("Elsewhere");
    const page = await get<{ session: SessionRow }>(w.brain, `/api/sessions/${id}`);
    expect(page.body.session.title).toBe("Second stretch");
  });

  it("falls back to the host and start date when a session has no record", async () => {
    const w = world();
    const a = w.open("a", w.shop, "codex");
    const b = w.open("b", w.shop, "weird-host");
    setStart(w, a, "2026-03-04T23:30:00Z");
    setStart(w, b, "2026-05-06T01:00:00Z");
    const list = await get<Page<SessionRow>>(w.brain, "/api/sessions");
    expect(list.body.rows.find((r) => r.id === a)?.title).toBe("Codex session, 2026-03-04");
    expect(list.body.rows.find((r) => r.id === b)?.title).toBe("weird-host session, 2026-05-06");
    const page = await get<{ session: SessionRow }>(w.brain, `/api/sessions/${a}`);
    expect(page.body.session.title).toBe("Codex session, 2026-03-04");
  });

  it("names a session by the same title where a document lists its sessions", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "Plan stretch" });
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    withStore(w.brain, (db) => {
      db.sqlite.prepare("UPDATE artifact SET session_id = ? WHERE id = ?").run(id, doc.id);
    });
    const page = await get<{ sessions: { id: string; label: string }[] }>(
      w.brain,
      `/api/documents/${doc.id}`,
    );
    expect(page.body.sessions).toEqual([expect.objectContaining({ id, label: "Plan stretch" })]);
  });
});
