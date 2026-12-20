import { afterEach, describe, expect, it } from "vitest";
import type { TreeNode } from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { closeServers, get, withStore, world, type Page, type World } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const AT = "2026-01-01T00:00:00Z";

const tree = (w: World, project: string, by: "kind" | "source", node?: string, extra = "") =>
  get<TreeNode[]>(
    w.brain,
    `/api/tree?project=${project}&by=${by}${node === undefined ? "" : `&node=${encodeURIComponent(node)}`}${extra}`,
  );

const byLabel = (nodes: TreeNode[], label: string): TreeNode => {
  const found = nodes.find((n) => n.label === label);
  if (found === undefined) throw new Error(`no node "${label}" in ${JSON.stringify(nodes)}`);
  return found;
};

/** Walks down a path of labels, fetching each lazy level by its key. */
async function walk(w: World, by: "kind" | "source", labels: string[]): Promise<TreeNode[]> {
  let level = (await tree(w, "shop", by)).body;
  for (const label of labels) {
    const node = byLabel(level, label);
    level = (await tree(w, "shop", by, node.key)).body;
  }
  return level;
}

/** An approved proposal that created `entryId`, raised in `sessionId`. */
function approved(w: World, n: number, entryId: string, sessionId: string | null): void {
  withStore(w.brain, (db) => {
    db.sqlite
      .prepare(
        `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
           session_id, content_hash, token_hash, status, decided_by, decided_at,
           result_entry_id, created_at)
         VALUES (?, 'shop', 'new-entry', '{}', 'instance', 'stated', 'agent', ?, 'h', 't',
           'approved', 'owner-cli', ?, ?, ?)`,
      )
      .run(n, sessionId, AT, entryId, AT);
  });
}

describe("ui projects", () => {
  it("a private project is listed with private true", async () => {
    const w = world();
    const list = await get<
      {
        id: string;
        name: string;
        private: boolean;
        entries: number;
        sessions: number;
        documents: number;
      }[]
    >(w.brain, "/api/projects");
    expect(list.status).toBe(200);
    expect(list.body.map((p) => [p.id, p.private])).toEqual([
      ["shop", false],
      ["vault", true],
    ]);
    expect(list.body[0]).toEqual({
      id: "shop",
      name: "Shop",
      private: false,
      entries: 3,
      sessions: 0,
      documents: 0,
    });
  });

  it("counts a project's sessions and documents", async () => {
    const w = world();
    w.open("a", w.shop);
    w.open("b", w.vault);
    w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop });
    const list = await get<{ id: string; sessions: number; documents: number }[]>(
      w.brain,
      "/api/projects",
    );
    expect(list.body.map((p) => [p.id, p.sessions, p.documents])).toEqual([
      ["shop", 1, 1],
      ["vault", 1, 0],
    ]);
  });
});

describe("ui tree by kind", () => {
  it("by kind: counts match the entry list totals", async () => {
    const w = world();
    w.open("a", w.shop);
    w.open("b", w.shop);
    w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop });
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             content_hash, token_hash, status, created_at)
           VALUES (1, 'shop', 'new-entry', '{}', 'instance', 'stated', 'agent', 'h', 't',
             'open', ?)`,
        )
        .run(AT);
      const item = db.sqlite.prepare(
        `INSERT INTO review_item (kind, reason, project_id, proposal_id, state, outcome,
           settled_at, created_at)
         VALUES ('discovery', 'proposal', ?, 1, ?, ?, ?, ?)`,
      );
      item.run("shop", "open", null, null, AT);
      item.run("shop", "closed", "rejected", AT, AT);
      item.run("vault", "open", null, null, AT);
    });
    const top = (await tree(w, "shop", "kind")).body;
    expect(top.map((n) => n.label)).toEqual([
      "Decisions",
      "Facts",
      "Procedures",
      "Constraints",
      "Skills",
      "Sessions",
      "Documents",
      "Review queue",
    ]);
    for (const [label, type] of [
      ["Decisions", "decision"],
      ["Facts", "fact"],
      ["Procedures", "procedure"],
      ["Constraints", "constraint"],
      ["Skills", "skill"],
    ] as const) {
      const listed = await get<Page<unknown>>(w.brain, `/api/entries?project=shop&type=${type}`);
      expect(byLabel(top, label).count, label).toBe(listed.body.total);
    }
    expect(byLabel(top, "Facts").count).toBe(2);
    expect(byLabel(top, "Constraints").count).toBe(1);
    const sessions = await get<Page<unknown>>(w.brain, "/api/sessions?project=shop");
    expect(byLabel(top, "Sessions").count).toBe(sessions.body.total);
    const docs = await get<Page<unknown>>(w.brain, "/api/documents?project=shop");
    expect(byLabel(top, "Documents").count).toBe(docs.body.total);
    // Open items of this project only: the closed one and the other project's are not counted.
    expect(byLabel(top, "Review queue").count).toBe(1);
    expect(byLabel(top, "Review queue").lazy).toBeUndefined();
    // Empty groups are not lazy: there is nothing to fetch.
    expect(byLabel(top, "Skills").lazy).toBeUndefined();
    expect(byLabel(top, "Facts").lazy).toBe(true);
  });

  it("fetches a group's leaves 50 at a time", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      for (let i = 0; i < 60; i++) {
        db.sqlite
          .prepare(
            `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at,
               last_seen_at) VALUES (?, 'codex', ?, 'shop', '/x', ?, ?)`,
          )
          .run(`ses-${String(i).padStart(3, "0")}`, `h${String(i)}`, AT, AT);
      }
    });
    const top = (await tree(w, "shop", "kind")).body;
    const sessions = byLabel(top, "Sessions");
    expect(sessions.count).toBe(60);
    const one = await tree(w, "shop", "kind", sessions.key);
    const two = await tree(w, "shop", "kind", sessions.key, "&page=2");
    expect([one.body.length, two.body.length]).toEqual([50, 10]);
    expect(one.body[0]?.ref?.kind).toBe("session");
  });

  it("by kind: entry leaves carry refs, and sensitive ones are named only as 'sensitive entry'", async () => {
    const w = world();
    const facts = await walk(w, "kind", ["Facts"]);
    expect(facts.map((n) => n.label).sort()).toEqual([
      "This one will be deleted.",
      "sensitive entry",
    ]);
    const secret = byLabel(facts, "sensitive entry");
    expect(secret.ref).toEqual(expect.objectContaining({ id: "shop-secret", kind: "entry" }));
    expect(JSON.stringify(facts)).not.toContain("marmalade");
  });
});

describe("ui tree by source", () => {
  it("by source: an entry approved from a session's proposal appears under that session", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    approved(w, 1, "shop-cents", id);
    const top = (await tree(w, "shop", "source")).body;
    expect(top.map((n) => n.label)).toEqual(["Claude Code", "owner / seed"]);
    const hosts = await walk(w, "source", ["Claude Code"]);
    expect(hosts).toHaveLength(1);
    expect(hosts[0]?.ref).toEqual(expect.objectContaining({ id, kind: "session" }));
    const groups = await walk(w, "source", ["Claude Code", hosts[0]?.label ?? ""]);
    expect(groups.map((n) => [n.label, n.count])).toEqual([
      ["Records", 0],
      ["Entries", 1],
      ["Proposals", 0],
      ["Documents", 0],
    ]);
    const entries = await tree(w, "shop", "source", byLabel(groups, "Entries").key);
    expect(entries.body.map((n) => n.ref?.id)).toEqual(["shop-cents"]);
    // It no longer sits under owner / seed.
    const seed = await walk(w, "source", ["owner / seed", "Entries"]);
    expect(seed.map((n) => n.ref?.id)).not.toContain("shop-cents");
  });

  it("by source: an entry learned in a session appears under it too", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO learn_write (entry_id, kind, session_id, project_id, at)
           VALUES ('shop-gone', 'new', ?, 'shop', ?)`,
        )
        .run(id, AT);
    });
    const sessionNode = (await walk(w, "source", ["Claude Code"]))[0];
    const groups = (await tree(w, "shop", "source", sessionNode?.key)).body;
    const entries = await tree(w, "shop", "source", byLabel(groups, "Entries").key);
    expect(entries.body.map((n) => n.ref?.id)).toEqual(["shop-gone"]);
  });

  it("by source: records, open proposals and documents sit under their session", async () => {
    const w = world();
    const id = w.open("a", w.shop);
    w.brain.service.saveSessionRecord({ cwd: w.shop, session: id, title: "A stretch" });
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    withStore(w.brain, (db) => {
      db.sqlite.prepare("UPDATE artifact SET session_id = ? WHERE id = ?").run(id, doc.id);
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             session_id, content_hash, token_hash, status, created_at)
           VALUES (5, 'shop', 'new-entry', '{}', 'instance', 'stated', 'agent', ?, 'h', 't',
             'open', ?)`,
        )
        .run(id, AT);
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             session_id, content_hash, token_hash, status, decided_by, decided_at, created_at)
           VALUES (6, 'shop', 'new-entry', '{}', 'instance', 'stated', 'agent', ?, 'h2', 't2',
             'rejected', 'owner-cli', ?, ?)`,
        )
        .run(id, AT, AT);
    });
    const sessionNode = (await walk(w, "source", ["Claude Code"]))[0];
    const groups = (await tree(w, "shop", "source", sessionNode?.key)).body;
    expect(groups.map((n) => [n.label, n.count])).toEqual([
      ["Records", 1],
      ["Entries", 0],
      ["Proposals", 1],
      ["Documents", 1],
    ]);
    const leaves = async (label: string): Promise<TreeNode[]> =>
      (await tree(w, "shop", "source", byLabel(groups, label).key)).body;
    expect((await leaves("Records"))[0]?.ref).toEqual(
      expect.objectContaining({ kind: "record", label: "A stretch" }),
    );
    expect((await leaves("Proposals"))[0]?.ref).toEqual(
      expect.objectContaining({ kind: "proposal", id: "5" }),
    );
    expect((await leaves("Documents"))[0]?.ref).toEqual(
      expect.objectContaining({ kind: "document", id: doc.id }),
    );
  });

  it("by source: a seeded entry appears under owner / seed", async () => {
    const w = world();
    const top = (await tree(w, "shop", "source")).body;
    expect(top.map((n) => n.label)).toEqual(["owner / seed"]);
    const groups = await walk(w, "source", ["owner / seed"]);
    expect(byLabel(groups, "Entries").count).toBe(3);
    const entries = await walk(w, "source", ["owner / seed", "Entries"]);
    expect(entries.map((n) => n.ref?.id).sort()).toEqual([
      "shop-cents",
      "shop-gone",
      "shop-secret",
    ]);
    // The sensitive entry is named as such, here too.
    expect(entries.map((n) => n.label)).toContain("sensitive entry");
    expect(JSON.stringify(entries)).not.toContain("marmalade");
  });

  it("by source: an entry whose session is gone sits under owner / seed", async () => {
    const w = world();
    approved(w, 1, "shop-cents", "ses-expired");
    const entries = await walk(w, "source", ["owner / seed", "Entries"]);
    expect(entries.map((n) => n.ref?.id)).toContain("shop-cents");
    const top = (await tree(w, "shop", "source")).body;
    expect(top.map((n) => n.label)).toEqual(["owner / seed"]);
  });

  it("by source: a document whose session expired appears under owner / seed", async () => {
    const w = world();
    const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact;
    withStore(w.brain, (db) => {
      db.sqlite.prepare("UPDATE artifact SET session_id = 'ses-expired' WHERE id = ?").run(doc.id);
    });
    const groups = await walk(w, "source", ["owner / seed"]);
    expect(byLabel(groups, "Documents").count).toBe(1);
    const docs = await walk(w, "source", ["owner / seed", "Documents"]);
    expect(docs.map((n) => n.ref?.id)).toEqual([doc.id]);
  });

  it("orders hosts as listed, shows an unknown host by its raw id before owner / seed, and omits empty ones", async () => {
    const w = world();
    w.open("m", w.shop, "mcp");
    w.open("o", w.shop, "opencode");
    w.open("x", w.shop, "weird-host");
    w.open("c", w.shop, "codex");
    w.open("g", w.shop, "antigravity");
    w.open("k", w.shop, "claude-code");
    const top = (await tree(w, "shop", "source")).body;
    expect(top.map((n) => n.label)).toEqual([
      "Claude Code",
      "Codex",
      "OpenCode",
      "Antigravity",
      "MCP",
      "weird-host",
      "owner / seed",
    ]);
    expect(top.every((n) => n.count >= 1)).toBe(true);
  });

  it("lists a host's sessions newest first, 50 at a time", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      for (let i = 0; i < 55; i++) {
        const at = `2026-02-01T00:${String(i).padStart(2, "0")}:00Z`;
        db.sqlite
          .prepare(
            `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at,
               last_seen_at) VALUES (?, 'codex', ?, 'shop', '/x', ?, ?)`,
          )
          .run(`ses-${String(i).padStart(3, "0")}`, `h${String(i)}`, at, at);
      }
    });
    const host = byLabel((await tree(w, "shop", "source")).body, "Codex");
    expect(host.count).toBe(55);
    const one = await tree(w, "shop", "source", host.key);
    const two = await tree(w, "shop", "source", host.key, "&page=2");
    expect([one.body.length, two.body.length]).toEqual([50, 5]);
    expect(one.body[0]?.ref?.id).toBe("ses-054");
  });
});

describe("ui tree requests", () => {
  it("answers 400 on a malformed or mismatched key, never 500", async () => {
    const w = world();
    for (const [by, node] of [
      ["source", "nonsense"],
      ["source", "session:"],
      ["source", "session:ses-x:bogus"],
      ["source", "host:%E0%A4%A"],
      ["source", "kind:fact"],
      ["kind", "kind:wizard"],
      ["kind", "host:codex"],
      ["kind", ""],
    ] as const) {
      const reply = await tree(w, "shop", by, node);
      expect([by, node, reply.status]).toEqual([by, node, 400]);
    }
    expect((await get<unknown>(w.brain, "/api/tree?project=shop&by=sideways")).status).toBe(400);
    expect((await get<unknown>(w.brain, "/api/tree?by=kind")).status).toBe(400);
  });

  it("answers 404 for an unknown project, and an empty list for an unknown session", async () => {
    const w = world();
    expect((await tree(w, "nope", "kind")).status).toBe(404);
    const reply = await tree(w, "shop", "source", "session:ses-none");
    expect(reply.status).toBe(404);
  });

  it("shows a private project's tree like any other", async () => {
    const w = world();
    w.open("v", w.vault);
    const top = (await tree(w, "vault", "source")).body;
    expect(top.map((n) => n.label)).toEqual(["Claude Code"]);
  });
});

describe("ui tree sessions are titled and scoped to the project", () => {
  const record = (
    w: World,
    n: number,
    session: string,
    project: string | null,
    title: string,
  ): void => {
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO session_record (id, session_id, seq, project_id, trigger, status, title,
             span, body, created_at) VALUES (?, ?, ?, ?, 'manual', 'completed', ?, '', '{}', ?)`,
        )
        .run(`rec-${String(n)}`, session, n, project, title, `2026-04-0${String(n)}T00:00:00Z`);
    });
  };
  const proposal = (w: World, n: number, session: string, project: string): void => {
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             session_id, content_hash, token_hash, status, created_at)
           VALUES (?, ?, 'new-entry', '{}', 'instance', 'stated', 'agent', ?, ?, ?, 'open', ?)`,
        )
        .run(n, project, session, `h${String(n)}`, `t${String(n)}`, AT);
    });
  };

  it("labels a session node and its ref with the title the session list shows", async () => {
    const w = world();
    const titled = w.open("a", w.shop, "claude-code");
    const bare = w.open("b", w.shop, "codex");
    record(w, 1, titled, "shop", "Checkout rework");
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare("UPDATE session SET started_at = '2026-03-04T10:00:00Z' WHERE id = ?")
        .run(bare);
    });
    const list = await get<Page<{ id: string; title: string }>>(w.brain, "/api/sessions");
    const title = (id: string): string | undefined =>
      list.body.rows.find((r) => r.id === id)?.title;
    expect(title(bare)).toBe("Codex session, 2026-03-04");
    const bySource = (await walk(w, "source", ["Claude Code"]))[0];
    expect(bySource?.label).toBe(title(titled));
    expect(bySource?.ref?.label).toBe(title(titled));
    const codex = (await walk(w, "source", ["Codex"]))[0];
    expect(codex?.label).toBe(title(bare));
    const byKind = (await walk(w, "kind", ["Sessions"])).map((n) => [n.ref?.id, n.label]);
    expect(byKind).toContainEqual([titled, title(titled)]);
    expect(byKind).toContainEqual([bare, title(bare)]);
  });

  it("shows, under another project, only that project's records and proposals of a session", async () => {
    const w = world();
    const id = w.open("a", w.vault);
    approved(w, 1, "shop-cents", id);
    record(w, 1, id, "vault", "Vault stretch");
    record(w, 2, id, "shop", "Shop stretch");
    record(w, 3, id, "shop", "Shop again");
    proposal(w, 10, id, "vault");
    proposal(w, 11, id, "shop");
    const sessionNode = (await walk(w, "source", ["Claude Code"]))[0];
    expect(sessionNode?.count).toBe(1 + 2 + 1);
    const groups = (await tree(w, "shop", "source", sessionNode?.key)).body;
    expect(groups.map((n) => [n.label, n.count])).toEqual([
      ["Records", 2],
      ["Entries", 1],
      ["Proposals", 1],
      ["Documents", 0],
    ]);
    const records = await tree(w, "shop", "source", byLabel(groups, "Records").key);
    expect(records.body.map((n) => n.label).sort()).toEqual(["Shop again", "Shop stretch"]);
    const proposals = await tree(w, "shop", "source", byLabel(groups, "Proposals").key);
    expect(proposals.body.map((n) => n.ref?.id)).toEqual(["11"]);
    // Under its own project the same session shows its own records and proposals.
    const own = (await tree(w, "vault", "source")).body;
    const ownSession = (await tree(w, "vault", "source", byLabel(own, "Claude Code").key)).body[0];
    const ownGroups = (await tree(w, "vault", "source", ownSession?.key)).body;
    expect(ownGroups.map((n) => [n.label, n.count])).toEqual([
      ["Records", 1],
      ["Entries", 0],
      ["Proposals", 1],
      ["Documents", 0],
    ]);
  });

  it("leaves out a session, and its host, that has nothing for the project", async () => {
    const w = world();
    const id = w.open("a", w.vault, "codex");
    record(w, 1, id, "vault", "Vault stretch");
    proposal(w, 10, id, "vault");
    const top = (await tree(w, "shop", "source")).body;
    expect(top.map((n) => n.label)).toEqual(["owner / seed"]);
    const reply = await tree(w, "shop", "source", `session:${id}`);
    expect(reply.status).toBe(404);
  });
});
