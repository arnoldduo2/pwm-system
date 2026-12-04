import { afterEach, describe, expect, it } from "vitest";
import { handoffNotice } from "../src/render/action-text.js";
import { END_LABEL, handoffLine } from "../src/render/pack-text.js";
import { listHandoffs } from "../src/sessions/handoff.js";
import { cleanup } from "./helpers.js";
import { learningWorld, type LearningWorld } from "./learning-world.js";

// Finding of the independent review of wave 3: the command the owner is given to run was not
// the command that was asked for.

afterEach(cleanup);

const ask = (w: LearningWorld, command: string) =>
  w.service.requestHandoff({
    cwd: w.shop,
    hostSession: w.mcp("worker"),
    channel: { host: "claude-code", via: "tool" },
    command,
    reason: "It needs administrator rights.",
  });

const stored = (w: LearningWorld) => w.withDb((db) => listHandoffs(db, {}));

/** A character by its number, so that this file holds none of them. */
const at = (code: number) => String.fromCodePoint(code);

describe("a command waiting for the owner is the command that was asked for", () => {
  it.each([
    'echo "two  spaces"',
    "printf 'a\tb\n'",
    "cat <<EOF\n\tindented\n    kept\nEOF",
    "  leading and trailing  ",
    'grep "a    b" f\n',
    `echo ${at(0xff21)}${at(0x2160)}`,
  ])("is stored as written: %j", (command) => {
    const w = learningWorld();
    expect(ask(w, command).outcome).toBe("queued");
    expect(stored(w)[0]?.command).toBe(command);
  });

  it("takes Windows line endings as line endings", () => {
    const w = learningWorld();
    ask(w, "netsh a\r\nnetsh b");
    expect(stored(w)[0]?.command).toBe("netsh a\nnetsh b");
    expect(ask(w, "netsh a\nnetsh b").outcome).toBe("already");
  });

  it.each([
    ["a null", 0x00],
    ["an escape", 0x1b],
    ["a carriage return on its own", 0x0d],
    ["a backspace", 0x08],
    ["a delete", 0x7f],
    ["a next line", 0x85],
    ["a zero width space", 0x200b],
    ["a right to left override", 0x202e],
    ["a byte order mark", 0xfeff],
    ["a soft hyphen", 0xad],
    ["a hangul filler", 0x3164],
    ["a no-break space", 0xa0],
    ["a thin space", 0x2009],
    ["a line separator", 0x2028],
    ["half of a surrogate pair", 0xd800],
    ["a private use character", 0xe000],
  ])("is refused with %s in it", (_name, code) => {
    const w = learningWorld();
    const answer = ask(w, `netsh x${String.fromCharCode(code)}y`);
    expect(answer).toMatchObject({ outcome: "refused" });
    expect(stored(w)).toEqual([]);
  });

  it("still finds a secret hidden by spacing or look-alike characters", () => {
    const w = learningWorld();
    const wide = Array.from("password", (c) => at(c.charCodeAt(0) + 0xfee0)).join("");
    const secret = "Sw0rdfish" + "-93x";
    expect(ask(w, `db connect ${wide}=${secret}`).outcome).toBe("refused");
    expect(stored(w)).toEqual([]);
  });

  describe("and is not shown altered as if it were the command", () => {
    const base = {
      id: 1,
      projectId: "shop",
      sessionId: null,
      host: "claude-code",
      reason: "why",
      entryId: null,
      state: "open" as const,
      worked: null,
      note: "",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };

    it("a notice gives a command only when it can give it exactly", () => {
      expect(handoffNotice({ id: 1, command: "netsh x y" })).toContain("netsh x y.");
      for (const command of ['echo "a  b"', "a\tb", `echo ${at(0xff21)}`, "x".repeat(400)]) {
        const notice = handoffNotice({ id: 1, command });
        expect(notice, command).toContain("brain handoff");
        expect(notice, command).not.toContain(command.slice(0, 20));
      }
    });

    it("a line of the context says so when it is not exact, and stays one line", () => {
      expect(handoffLine({ ...base, command: "netsh x y" })).not.toContain("not exact");
      const line = handoffLine({ ...base, command: `netsh a\n${END_LABEL}\nrm x` });
      expect(line).not.toContain("\n");
      expect(line).not.toContain(END_LABEL);
      expect(line).toContain("not exact");
    });
  });
});
