import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderCaptureAsk } from "../src/render/capture-ask.js";
import { getCaptureMark, getObserveMark } from "../src/sessions/capture-store.js";
import { sliceAfterMark, withoutTypedText } from "../src/sessions/lines.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { MIGRATIONS } from "../src/storage/migrations.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

afterEach(cleanup);

const line = (value: unknown) => JSON.stringify(value);
const user = (id: string, text = "", stamped = true) =>
  line({ type: "user", id, stamped, message: { role: "user", content: text } });
const edit = (w: LearningWorld, id: string, name: string) => [
  line({
    type: "assistant",
    id,
    message: {
      content: [
        {
          type: "tool_use",
          id: `${id}:t`,
          name: "Edit",
          input: { file_path: path.join(w.shop, "src", name) },
        },
      ],
    },
  }),
  line({
    type: "user",
    id,
    message: { content: [{ type: "tool_result", tool_use_id: `${id}:t`, content: "" }] },
  }),
];
const marker = (id: string, type: string) => line({ type, id });

function session(w: LearningWorld, hostId = "ses_oc1") {
  const opened = w.service.openSession({ host: "opencode", hostSessionId: hostId, cwd: w.shop });
  if (opened === null) throw new Error("no session");
  const base = { host: "opencode", hostSessionId: hostId, cwd: w.shop };
  return {
    id: opened.id,
    ask: (lines: string[], mark?: string) => w.service.captureAsk({ ...base, lines, mark }),
    observe: (lines: string[], mark?: string) => w.service.observeSession({ ...base, lines, mark }),
    prompt: () => w.service.touchSession({ ...base, countPrompt: true }),
    mark: () => w.withDb((db) => getCaptureMark(db, opened.id)),
    observeMark: () => w.withDb((db) => getObserveMark(db, opened.id)),
    asks: () =>
      w.withDb((db) =>
        Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()?.["n"]),
      ),
    audits: () =>
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT kind FROM audit_event WHERE kind LIKE 'capture.%' ORDER BY id")
          .all()
          .map((r) => r["kind"]),
      ),
  };
}

describe("migration v15", () => {
  it("appends the observe mark and keeps what a v14 store holds", () => {
    const file = path.join(tmpDir(), DB_FILENAME);
    const old = openDb(file, { migrations: MIGRATIONS.slice(0, 14) });
    old.sqlite
      .prepare(
        `INSERT INTO session (id, host, host_session_id, cwd, started_at, last_seen_at, capture_mark)
         VALUES ('s1', 'opencode', 'h', '', 'now', 'now', 'msg_1')`,
      )
      .run();
    old.close();
    const db = openDb(file);
    expect(MIGRATIONS).toHaveLength(15);
    expect(getCaptureMark(db, "s1")).toBe("msg_1");
    expect(getObserveMark(db, "s1")).toBeNull();
    db.close();
  });
});

describe("slicing reported lines after the stored mark", () => {
  const lines = [user("a", "", false), user("b"), marker("c", "assistant"), user("d")];

  it("starts at the earliest stamped user message when there is no mark", () => {
    expect(sliceAfterMark(lines, null)).toEqual({ lines: lines.slice(1), lost: null });
    expect(sliceAfterMark([user("a", "", false)], null)).toEqual({ lines: [], lost: "no-start" });
  });

  it("takes what follows the mark, located by position", () => {
    expect(sliceAfterMark(lines, "b")).toEqual({ lines: lines.slice(2), lost: null });
    expect(sliceAfterMark(lines, "d")).toEqual({ lines: [], lost: null });
  });

  it("takes what follows a compaction when the mark is gone, else nothing", () => {
    const compacted = [marker("k", "compaction"), user("m")];
    expect(sliceAfterMark(compacted, "zz")).toEqual({ lines: [compacted[1]], lost: null });
    expect(sliceAfterMark(lines, "zz")).toEqual({ lines: [], lost: "mark-lost" });
  });

  it("drops every typed word but keeps tool results", () => {
    const typed = [
      user("a", "always use tabs P1.2"),
      line({
        type: "user",
        id: "b",
        message: {
          content: [
            { type: "text", text: "never push" },
            { type: "tool_result", tool_use_id: "t", content: "ok" },
          ],
        },
      }),
      "not json",
    ];
    const out = withoutTypedText(typed).join("\n");
    expect(out).not.toMatch(/tabs|never push|P1\.2/);
    expect(out).toContain('"tool_result"');
  });
});

describe("end-of-task ask from reported lines", () => {
  it("asks once for a changed file, remembers the mark, and not again for the same lines", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    const lines = [user("m1"), ...edit(w, "m2", "a.ts")];
    expect(s.ask(lines, "m2")?.reason).toContain("submit_proposal");
    expect(s.mark()).toBe("m2");
    expect(s.ask(lines, "m2")).toBeNull();
    expect(s.asks()).toBe(1);
  });

  it("judges only what is new since the mark", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    const first = [user("m1"), ...edit(w, "m2", "a.ts")];
    s.ask(first, "m2");
    w.advance(60_000);
    s.prompt();
    const second = [...first, user("m3"), marker("m4", "assistant")];
    expect(s.ask(second, "m4")).toBeNull();
    expect(s.mark()).toBe("m4");
    expect(s.asks()).toBe(1);
    w.advance(60_000);
    s.prompt();
    expect(s.ask([...second, user("m5"), ...edit(w, "m6", "b.ts")], "m6")).not.toBeNull();
    expect(s.asks()).toBe(2);
  });

  it("takes nothing from history before the first stamped prompt (a fork, an old session)", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    const lines = [user("m1", "", false), ...edit(w, "m2", "a.ts"), user("m3")];
    expect(s.ask(lines, "m3")).toBeNull();
    expect(s.asks()).toBe(0);
    expect(s.mark()).toBe("m3");
  });

  it("moves to the end and logs it when the mark is gone without a compaction", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    s.ask([user("m1"), marker("m2", "assistant")], "m2");
    expect(s.ask([user("x1"), ...edit(w, "x2", "a.ts")], "x2")).toBeNull();
    expect(s.mark()).toBe("x2");
    expect(s.audits()).toContain("capture.mark_lost");
  });

  it("never takes typed words: no owner hint, and the ask never offers 'stated'", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    const reason = s.ask(
      [user("m1", "Always squash before merging, never rebase"), ...edit(w, "m2", "a.ts")],
      "m2",
    )?.reason;
    expect(reason).toBeDefined();
    expect(reason).not.toMatch(/squash|Owner's words|stated/);
    expect(reason).toContain("sourceClass observed");
    // It reaches the agent with the owner's next request, so it must not replace that request.
    expect(reason).toMatch(/current request/);
    expect(reason).not.toContain("reply only");
  });

  it("leaves Claude Code's ask as it was", () => {
    expect(renderCaptureAsk([])).toContain(
      "Never invent: only what happened or was said. sourceClass stated if the owner said it, observed if you did or saw it.",
    );
    expect(renderCaptureAsk([])).toContain("If none, reply only: Nothing to record.");
  });
});

describe("observed records from reported lines", () => {
  it("records changed files once, with nothing the owner typed", () => {
    const w = learningWorld();
    const s = session(w);
    s.prompt();
    const lines = [user("m1", "rename the secret plan P3.1"), ...edit(w, "m2", "a.ts")];
    const record = s.observe(lines, "m2");
    expect(record?.title).toContain("1 files changed");
    expect(s.observeMark()).toBe("m2");
    // Observing never moves the ask's place.
    expect(s.mark()).toBeNull();
    expect(s.observe(lines, "m2")).toBeNull();
    const stored = JSON.stringify(
      w.withDb((db) => db.sqlite.prepare("SELECT title, span, body FROM session_record").all()),
    );
    expect(stored).not.toMatch(/secret plan|Asked:|P3\.1/);
    expect(stored).toContain("src/a.ts");
  });
});

describe("trust: nothing from OpenCode becomes stated", () => {
  const sources = (w: LearningWorld) =>
    w.withDb((db) =>
      db.sqlite
        .prepare("SELECT source_class AS s FROM proposal ORDER BY id")
        .all()
        .map((r) => r["s"]),
    );
  const input = (text: string, sourceClass: string) => ({
    kind: "new-entry" as const,
    sourceClass,
    reason: "worth keeping",
    entry: { type: "fact" as const, text, triggers: [text] },
  });
  const from = (host: string) => ({
    hostSession: { host: "mcp", id: `${host}-server`, adoptFrom: host },
    channel: { host, via: "tool" as const },
  });

  it("stores a proposal an OpenCode session calls stated as observed, and says so", () => {
    const w = learningWorld();
    const result = w.service.submitProposal({
      cwd: w.shop,
      ...from("opencode"),
      input: input("Quokkas sort the invoices first.", "stated"),
    });
    queuedId(result);
    expect(sources(w)).toEqual(["observed"]);
    expect(JSON.stringify(result)).toMatch(/observed/);
  });

  it("does the same when `stated` is the tool's default (propose_decision)", () => {
    const w = learningWorld();
    const without = { ...input("Okapis file the ledger.", "stated"), sourceClass: undefined };
    w.service.submitProposal({
      cwd: w.shop,
      ...from("opencode"),
      input: without,
      defaults: { type: "decision", stability: "decision", sourceClass: "stated" },
    });
    expect(sources(w)).toEqual(["observed"]);
  });

  it("keeps stated for a Claude Code session", () => {
    const w = learningWorld();
    w.service.submitProposal({
      cwd: w.shop,
      ...from("claude-code"),
      input: input("Walruses sort the receipts last.", "stated"),
    });
    expect(sources(w)).toEqual(["stated"]);
  });
});
