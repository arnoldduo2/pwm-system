import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpServer, endOnSignals } from "../src/mcp/server.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { getCaptureOffset } from "../src/sessions/capture-store.js";
import type { BrainService } from "../src/service/brain-service.js";
import { sessionIdFor } from "../src/sessions/ledger.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Regression tests for the session watching and task-end capture fixes, all through the hooks.

afterEach(cleanup);

const NL = String.fromCharCode(10);
const HOST_ID = "fix-1";
const MB = 1024 * 1024;

const t = {
  prompt: (text: string) => ({ type: "user", message: { role: "user", content: text } }),
  use: (id: string, name: string, input: Record<string, unknown>) => ({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
  }),
  result: (id: string, content: string, isError = false) => ({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }],
    },
  }),
};
/** Filler that says nothing: results nobody asked for, about 1 MB each. */
const filler = (megabytes: number) =>
  Array.from({ length: megabytes }, () => t.result("none", "y".repeat(MB)));

const dialog = (id: string, question: string, options: string[], answer: string) => [
  t.use(id, "AskUserQuestion", {
    questions: [{ question, options: options.map((label) => ({ label })) }],
  }),
  t.result(id, `The user answered: "${question}"="${answer}". Continue.`),
];

/** A shop session driven only through the Claude Code hooks. */
function hooked(
  w: LearningWorld,
  options: { history?: unknown[]; source?: string; missing?: boolean; service?: BrainService } = {},
) {
  const dir = path.join(w.home, ".claude", "projects", "shop");
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${HOST_ID}.jsonl`);
  const text = (events: unknown[]) => events.map((e) => JSON.stringify(e) + NL).join("");
  if (options.missing !== true) fs.writeFileSync(file, text(options.history ?? []));
  const adapter = createClaudeCodeAdapter(options.service ?? w.service, w.shop, { home: w.home });
  const send = (event: string, extra: Record<string, unknown> = {}) =>
    adapter.handle(
      event,
      JSON.stringify({ cwd: w.shop, session_id: HOST_ID, transcript_path: file, ...extra }),
    );
  send("session-start", { source: options.source ?? "startup" });
  const id = sessionIdFor("claude-code", HOST_ID);
  const column = (name: string) =>
    w.withDb(
      (db) => db.sqlite.prepare(`SELECT ${name} AS v FROM session WHERE id = ?`).get(id)?.["v"],
    );
  return {
    send,
    dir,
    column,
    file: () => file,
    moveTo: (next: string) => {
      fs.mkdirSync(path.dirname(next), { recursive: true });
      fs.renameSync(file, next);
      file = next;
    },
    use: (next: string) => {
      file = next;
    },
    write: (...events: unknown[]) => {
      fs.writeFileSync(file, text(events));
    },
    append: (...events: unknown[]) => {
      fs.appendFileSync(file, text(events));
    },
    size: () => fs.statSync(file).size,
    /** A row from before sessions were given a capture place. */
    unplace: () => {
      w.withDb((db) =>
        db.sqlite
          .prepare("UPDATE session SET capture_offset = 0, capture_moved_at = NULL WHERE id = ?")
          .run(id),
      );
    },
    /** The owner sends a prompt, a second after whatever came before. */
    prompt: (words: string) => {
      w.advance(1_000);
      send("user-prompt-submit", { prompt: words });
      fs.appendFileSync(file, text([t.prompt(words)]));
      w.advance(1_000);
    },
    save: (fact: string) => {
      w.propose(fact, { session: HOST_ID, triggers: [fact.slice(0, 20)] });
    },
    edit: (name: string) =>
      t.use(name, "Edit", { file_path: path.join(w.shop, "src", `${name}.ts`) }),
    stop: (active = false) => send("stop", { stop_hook_active: active }),
    records: () =>
      w.withDb((db) =>
        db.sqlite
          .prepare("SELECT body FROM session_record ORDER BY seq")
          .all()
          .map(
            (r) =>
              JSON.parse(String(r["body"])) as {
                achieved: string[];
                openItems: string[];
                choices: { question: string; options: string[]; chosen: string }[];
              },
          ),
      ),
    captureOffset: () => w.withDb((db) => getCaptureOffset(db, id)),
    asks: () =>
      w.withDb((db) =>
        Number(db.sqlite.prepare("SELECT COUNT(*) AS n FROM task_capture").get()?.["n"]),
      ),
  };
}

describe("1. a long or refused item never stalls the watcher", () => {
  it("records cut items within the limits and moves the offset", () => {
    const w = learningWorld();
    const s = hooked(w);
    const long = (n: number) => "word ".repeat(n).trim();
    const edits = Array.from({ length: 12 }, (_, i) =>
      t.use(`f${String(i)}`, "Edit", {
        file_path: path.join(w.shop, "src", "a-rather-long-folder-name", `file-${String(i)}.ts`),
      }),
    );
    s.append(
      t.prompt(long(80)),
      ...edits,
      t.use("c", "Bash", { command: "git commit -m x" }),
      t.result("c", `[main 1a2b3c4] ${long(80)}`),
      ...dialog("q", long(80), [long(50), "No"], long(50)),
    );
    s.send("session-end");
    const [record] = s.records();
    expect(record).toBeDefined();
    expect(record?.openItems).toHaveLength(1);
    expect(record?.openItems[0]?.endsWith("...")).toBe(true);
    expect(record?.achieved.some((a) => a.startsWith("Files changed: "))).toBe(true);
    expect(record?.achieved.some((a) => a.startsWith("Commit "))).toBe(true);
    expect(record?.choices).toHaveLength(1);
    expect(record?.choices[0]?.options).toHaveLength(2);
    for (const item of [...(record?.openItems ?? []), ...(record?.achieved ?? [])]) {
      expect(item.length).toBeLessThanOrEqual(300);
    }
    expect(s.column("transcript_offset")).toBe(s.size());
  });

  it("drops what is refused, keeps the rest and moves the offset", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(
      t.prompt("Pick who goes first"),
      ...dialog("q", "Who goes first?", ["User: me", "Agent: it"], "User: me"),
    );
    s.send("pre-compact");
    const [record] = s.records();
    expect(record?.openItems).toEqual(["Asked: Pick who goes first"]);
    expect(record?.choices).toEqual([
      { question: "Who goes first?", options: [], chosen: "User: me" },
    ]);
    expect(s.column("transcript_offset")).toBe(s.size());
    s.append(t.prompt("Carry on"));
    s.send("pre-compact");
    expect(s.records()).toHaveLength(2);
  });
});

describe("2. a session that predates capture", () => {
  it("does not ask a status question about earlier work", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.unplace();
    s.append(t.prompt("Always deploy the old way"), s.edit("old"), t.prompt("What is the status?"));
    expect(s.stop()).toBe("");
    expect(s.asks()).toBe(0);
    expect(s.captureOffset()).toBe(s.size());
  });

  it("asks for the current task without words from two turns back", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.unplace();
    s.append(
      t.prompt("Always deploy the oldest way"),
      s.edit("old"),
      t.prompt("Look at it"),
      t.prompt("Never skip the tests"),
      s.edit("new"),
      ...filler(5),
    );
    const out = s.stop();
    expect(out).toContain("Never skip the tests");
    expect(out).not.toContain("oldest way");
  }, 30_000);

  it("prefers the newest rule words and decisions", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(
      t.prompt("Do the release"),
      ...["one", "two", "three"].flatMap((n) => dialog(n, `Pick ${n}?`, ["Yes"], "Yes")),
    );
    const out = s.stop();
    expect(out).toContain("Pick three?");
    expect(out).toContain("Pick two?");
    expect(out).not.toContain("Pick one?");
  });
});

describe("3. every Stop spends the span", () => {
  it("spends a read-only task", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(t.prompt("Look around"), t.use("r", "Read", { file_path: "a.ts" }));
    expect(s.stop()).toBe("");
    expect(s.captureOffset()).toBe(s.size());
  });

  it("spends the reply to an ask on a stop_hook_active Stop", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    expect(s.stop()).not.toBe("");
    w.advance(1_000);
    s.append(s.edit("reply"));
    expect(s.stop(true)).toBe("");
    expect(s.captureOffset()).toBe(s.size());
    s.prompt("What is the status?");
    expect(s.stop()).toBe("");
    expect(s.asks()).toBe(1);
  });

  it("leaves the span on a stop_hook_active Stop when nothing was asked since the prompt", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    expect(s.stop()).not.toBe("");
    s.prompt("Now the report");
    s.append(s.edit("b"));
    const before = s.captureOffset();
    expect(s.stop(true)).toBe("");
    expect(s.captureOffset()).toBe(before);
    expect(s.asks()).toBe(1);
    expect(s.stop()).not.toBe("");
  });

  it("leaves nothing of a very large task for the next Stop", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(t.prompt("Fix the scanner"), s.edit("a"), ...filler(18), s.edit("b"));
    expect(s.stop()).not.toBe("");
    expect(s.captureOffset()).toBe(s.size());
    expect(s.asks()).toBe(1);
  }, 30_000);
});

describe("4. a failed or denied edit", () => {
  it("is not a changed file", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(t.prompt("Fix the scanner"), s.edit("a"), t.result("a", "denied", true));
    expect(s.stop()).toBe("");
    s.send("session-end");
    expect(s.records()[0]?.achieved).toEqual([]);
  });

  it("does not hide another edit of the same file that worked", () => {
    const w = learningWorld();
    const s = hooked(w);
    const file = path.join(w.shop, "src", "a.ts");
    s.append(
      t.prompt("Fix the scanner"),
      t.use("ok", "Edit", { file_path: file }),
      t.result("ok", "done"),
      t.use("no", "Edit", { file_path: file }),
      t.result("no", "failed", true),
    );
    s.send("session-end");
    expect(s.records()[0]?.achieved).toEqual(["Files changed: src/a.ts"]);
  });
});

describe("5. a long transcript at compaction and session end", () => {
  for (const event of ["pre-compact", "session-end"]) {
    it(`is read to the end at ${event}`, () => {
      const w = learningWorld();
      const s = hooked(w);
      s.append(t.prompt("First part"), ...filler(9), t.prompt("Last part"));
      s.send(event);
      expect(s.column("transcript_offset")).toBe(s.size());
      expect(s.records().at(-1)?.openItems).toEqual(["Asked: Last part"]);
    }, 30_000);
  }
});

describe("6. a replaced, smaller transcript", () => {
  it("resets the capture offset", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(t.prompt("Fix the scanner"), s.edit("a"), s.edit("b"), s.edit("c"));
    expect(s.stop()).not.toBe("");
    w.advance(60_000);
    s.write(t.prompt("Short"), s.edit("z"));
    expect(s.stop()).not.toBe("");
    expect(s.captureOffset()).toBe(s.size());
    w.advance(60_000);
    s.append(t.prompt("More"), s.edit("y"));
    expect(s.stop()).not.toBe("");
    expect(s.asks()).toBe(3);
  });
});

describe("7. a moved transcript", () => {
  for (const event of ["pre-compact", "stop"]) {
    it(`is followed at ${event} when it still carries the session's own id`, () => {
      const w = learningWorld();
      const s = hooked(w);
      s.moveTo(path.join(w.home, ".claude", "projects", "elsewhere", `${HOST_ID}.jsonl`));
      s.append(t.prompt("Fix the scanner"), s.edit("a"));
      const out = s.send(event, { stop_hook_active: false });
      if (event === "stop") expect(out).not.toBe("");
      else expect(s.records()).toHaveLength(1);
      expect(String(s.column("transcript_pointer"))).toContain("elsewhere");
    });
  }

  it("is refused under another name or outside the host's folder", () => {
    const w = learningWorld();
    const s = hooked(w);
    const before = s.column("transcript_pointer");
    for (const next of [
      path.join(s.dir, "someone-else.jsonl"),
      path.join(w.home, "Documents", `${HOST_ID}.jsonl`),
    ]) {
      fs.mkdirSync(path.dirname(next), { recursive: true });
      s.use(next);
      s.write(t.prompt("Fix the scanner"), s.edit("a"));
      expect(s.stop()).toBe("");
      s.send("pre-compact");
    }
    expect(s.records()).toEqual([]);
    expect(s.column("transcript_pointer")).toBe(before);
  });
});

describe("8. a tool call split across two readings", () => {
  it("still records the commit, the test and the decision", () => {
    const w = learningWorld();
    const s = hooked(w);
    const [asked, answered] = dialog("q", "Ship it?", ["Yes"], "Yes");
    s.append(
      t.prompt("Release"),
      t.use("t", "Bash", { command: "pnpm test" }),
      t.use("c", "Bash", { command: "git commit -m x" }),
      asked,
    );
    s.send("pre-compact");
    s.append(t.result("t", "ok"), t.result("c", "[main 1a2b3c4] Ship"), answered);
    s.send("pre-compact");
    const last = s.records().at(-1);
    expect(last?.achieved).toContain("Commit 1a2b3c4 Ship");
    expect(last?.achieved).toContain("Test passed: pnpm test");
    expect(last?.choices).toHaveLength(1);
  });
});

describe("9. a signalled MCP server", () => {
  it("ends its own session before it exits", async () => {
    const w = learningWorld();
    const server = createMcpServer(w.service, w.shop, "proc-1");
    await server.connect(new StdioServerTransport(new PassThrough(), new PassThrough()));
    w.service.registerProcessSession({
      cwd: w.shop,
      hostSession: { host: "mcp", id: "proc-1" },
      channel: { host: "unknown", via: "tool" },
    });
    const ended = () =>
      w.withDb(
        (db) =>
          db.sqlite
            .prepare("SELECT ended_at AS v FROM session WHERE id = ?")
            .get(sessionIdFor("mcp", "proc-1"))?.["v"],
      );
    expect(ended()).toBeNull();
    const signals = new EventEmitter();
    const exited = new Promise<void>((resolve) => {
      endOnSignals(server, signals, resolve);
    });
    signals.emit("SIGTERM");
    await exited;
    expect(ended()).not.toBeNull();
  });
});

describe("10. session end inside the host's budget", () => {
  /** A service that notes the order and the requests of the calls that matter here. */
  function noted(service: BrainService) {
    const calls: [string, unknown][] = [];
    const proxy = new Proxy(service, {
      get(target, name, receiver) {
        const value: unknown = Reflect.get(target, name, receiver);
        if (name !== "closeSession" && name !== "observeSession") return value;
        return (request: unknown) => {
          calls.push([name, request]);
          return (value as (r: unknown) => unknown).call(target, request);
        };
      },
    });
    return { service: proxy, calls };
  }

  it("closes the session before reading, and gives the reading under a second", () => {
    const w = learningWorld();
    const spy = noted(w.service);
    const s = hooked(w, { service: spy.service });
    s.append(t.prompt("Fix the scanner"));
    s.send("session-end");
    expect(spy.calls.map(([name]) => name)).toEqual(["closeSession", "observeSession"]);
    expect(spy.calls[1]?.[1]).toMatchObject({ drainMs: 700 });
    expect(s.column("ended_at")).not.toBeNull();
    expect(s.records()).toHaveLength(1);
  });

  it("takes no further reading once its time is used", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.append(t.prompt("First part"), ...filler(9), t.prompt("Last part"));
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 800));
    try {
      s.send("session-end");
    } finally {
      clock.mockRestore();
    }
    expect(s.records()).toHaveLength(1);
    expect(Number(s.column("transcript_offset"))).toBeLessThan(s.size());
  }, 30_000);
});

describe("11. a quiet Stop does not hide a save", () => {
  it("counts a save made since the prompt, across a quiet Stop", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.save("The scanner skips dotfiles on purpose.");
    w.advance(1_000);
    expect(s.stop()).toBe("");
    w.advance(1_000);
    s.append(s.edit("a"));
    expect(s.stop()).toBe("");
    expect(s.asks()).toBe(1); // the row for the task saved for
  });

  it("counts it within one span too large for one reading", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.save("The scanner skips dotfiles on purpose.");
    w.advance(1_000);
    s.append(...filler(18), s.edit("a"));
    expect(s.stop()).toBe("");
  }, 30_000);
});

describe("12. a new session's capture place", () => {
  it("keeps an interrupted first turn", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    s.prompt("Carry on");
    expect(s.stop()).not.toBe("");
  });

  it("keeps it when the transcript did not exist yet at the start", () => {
    const w = learningWorld();
    const s = hooked(w, { missing: true });
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    s.prompt("Carry on");
    expect(s.stop()).not.toBe("");
  });

  for (const source of ["resume", "fork"]) {
    it(`places a ${source} with history at its end`, () => {
      const w = learningWorld();
      const old = { type: "assistant", message: { content: [] } };
      const s = hooked(w, { source, history: [t.prompt("Old work"), old] });
      expect(s.captureOffset()).toBe(s.size());
    });

    it(`does not place a ${source} at 0 before its history is there`, () => {
      const w = learningWorld();
      const s = hooked(w, { source, missing: true });
      s.write(t.prompt("Old work"), s.edit("old"), t.prompt("What is the status?"));
      expect(s.stop()).toBe("");
    });
  }
});

describe("13. rule words carry one turn", () => {
  it("offers the previous message's rule with the next task's ask", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Always use pnpm here");
    expect(s.stop()).toBe("");
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    expect(s.stop()).toContain("Always use pnpm here");
  });

  it("does not make a quiet turn a task, nor reach two turns back", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Always use pnpm here");
    expect(s.stop()).toBe("");
    s.prompt("What is the status?");
    expect(s.stop()).toBe("");
    s.prompt("Fix the scanner");
    s.append(s.edit("a"));
    const out = s.stop();
    expect(out).not.toBe("");
    expect(out).not.toContain("pnpm");
  });

  it("does not offer again what an ask already covered", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Always use pnpm here");
    s.append(s.edit("a"));
    expect(s.stop()).toContain("pnpm");
    s.prompt("Fix the report");
    s.append(s.edit("b"));
    const out = s.stop();
    expect(out).not.toBe("");
    expect(out).not.toContain("pnpm");
  });
});

describe("14. the name that counts is the real file's", () => {
  it("refuses a path with the session's name that resolves to another transcript", () => {
    const w = learningWorld();
    const s = hooked(w);
    const other = path.join(s.dir, "someone-else.jsonl");
    fs.writeFileSync(other, JSON.stringify(t.prompt("Their work")) + NL);
    const named = path.join(w.home, ".claude", "projects", "elsewhere", `${HOST_ID}.jsonl`);
    const real = fs.realpathSync;
    const link = vi
      .spyOn(fs, "realpathSync")
      .mockImplementation((p: fs.PathLike) => real(p === named ? other : p));
    try {
      s.use(named);
      s.send("pre-compact");
    } finally {
      link.mockRestore();
    }
    expect(s.records()).toEqual([]);
  });
});

describe("15. smaller faults", () => {
  it("exits after a short wait when closing hangs", () => {
    vi.useFakeTimers();
    try {
      const signals = new EventEmitter();
      let exits = 0;
      const hung = { close: () => new Promise<void>(() => undefined) };
      endOnSignals(hung, signals, () => (exits += 1));
      signals.emit("SIGINT");
      expect(exits).toBe(0);
      vi.advanceTimersByTime(2_000);
      expect(exits).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops when another Stop moved the place, rather than ask on a later part", () => {
    const w = learningWorld();
    const s = hooked(w);
    s.prompt("Fix the scanner");
    s.append(...filler(18), s.edit("a"));
    const open = fs.openSync;
    let raced = false;
    const spy = vi.spyOn(fs, "openSync").mockImplementation((...args) => {
      if (!raced && String(args[0]).endsWith(".jsonl")) {
        raced = true;
        const other = openDb(path.join(w.storeDir, DB_FILENAME));
        other.sqlite.exec("UPDATE session SET capture_offset = 1");
        other.close();
      }
      return open(...args);
    });
    try {
      expect(s.stop()).toBe("");
    } finally {
      spy.mockRestore();
    }
    expect(raced).toBe(true);
    expect(s.asks()).toBe(0);
  }, 30_000);

  for (const [what, content] of [
    ["emptied", ""],
    ["half-written", '{"type":"user","mess'],
  ] as const) {
    it(`resets the place for an ${what} replacement`, () => {
      const w = learningWorld();
      const s = hooked(w);
      s.prompt("Fix the scanner");
      s.append(s.edit("a"));
      expect(s.stop()).not.toBe("");
      fs.writeFileSync(s.file(), content);
      expect(s.stop()).toBe("");
      expect(s.captureOffset()).toBe(0);
      // Written out in full, longer than before: read as new, from its latest prompt.
      w.advance(60_000);
      s.write(
        t.prompt("Earlier"),
        s.edit("old"),
        ...filler(1),
        t.prompt("Between"),
        t.prompt("What is the status?"),
      );
      expect(s.stop()).toBe("");
      expect(s.captureOffset()).toBe(s.size());
    }, 30_000);
  }
});
