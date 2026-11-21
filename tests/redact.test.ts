import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SECRET_KINDS,
  luhn,
  persistable,
  redact,
  scan,
  type SecretKind,
} from "../src/safety/redact.js";
import { PayloadRefusedError } from "../src/safety/text.js";
import { DB_FILENAME, openDb } from "../src/storage/db.js";
import { audit } from "../src/storage/store.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

// Stage 3.1 of Phase 3: one redaction function at every persistence boundary.

afterEach(cleanup);

/** One planted value per named kind. Every secret-shaped line carries the marker FAKE. */
const PLANTED: Readonly<Record<SecretKind, string>> = {
  "api-key": "the key is sk-ant-FAKEFAKEFAKEFAKEFAKEFAKE0000 for now",
  token: "export GITHUB_TOKEN ghp_FAKE0000FAKE0000FAKE0000FAKE0000FAKE",
  password: "login with password=FAKEhunter2xyz today",
  "connection-string": "postgres://report:FAKE-Passw0rd-0000@db.internal:5432/erp",
  "private-key": ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" "),
  "card-number": "card 4111 1111 1111 1111 on file",
  "id-number": "national id 63-123456 A 42 on the form",
};

const COMMIT_HASH = "da39a3ee5e6b4b0d3255bfef95601890afd80709";
const SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const UUID = "123e4567-e89b-12d3-a456-426614174000";
const MIXED_40 = "Zx9Qw3Er7Ty1Ui5Op2As4Df6Gh8Jk0LmFAKEtokn";

function rawStore(storeDir: string): string {
  const files = fs.readdirSync(storeDir).filter((f) => f.startsWith(DB_FILENAME));
  return Buffer.concat(files.map((f) => fs.readFileSync(path.join(storeDir, f)))).toString(
    "latin1",
  );
}

describe("named patterns", () => {
  it.each(SECRET_KINDS.map((kind) => [kind] as const))("catches %s", (kind) => {
    const report = scan(PLANTED[kind]);
    expect(report.total).toBeGreaterThan(0);
    expect(report.counts[kind]).toBeGreaterThan(0);
  });

  it("checks card numbers with Luhn, with spaces or dashes, and ignores a repeated digit", () => {
    expect(luhn("4111111111111111")).toBe(true);
    expect(luhn("4111111111111112")).toBe(false);
    expect(scan("4111-1111-1111-1111").counts["card-number"]).toBe(1);
    expect(scan("4111111111111111").counts["card-number"]).toBe(1);
    // A Luhn-invalid 16-digit number is an order number or a timestamp, not a card.
    expect(scan("order 4111 1111 1111 1112 shipped").total).toBe(0);
    expect(scan("0000 0000 0000 0000").total).toBe(0);
  });

  it("catches the three ID numbers: Zimbabwe, South Africa, US", () => {
    expect(scan("63-123456 A 42").counts["id-number"]).toBe(1);
    expect(scan("08-2047823Q29").counts["id-number"]).toBe(1);
    expect(luhn("8001015009087")).toBe(true);
    expect(scan("ID 8001015009087").counts["id-number"]).toBe(1);
    expect(scan("ssn 123-45-6789").counts["id-number"]).toBe(1);
    expect(scan("call 011-555-0100 or see RFC 123-456").total).toBe(0);
  });

  it("lets a commit hash, a SHA-256 digest and a UUID pass", () => {
    for (const value of [COMMIT_HASH, SHA256, UUID, `fixed in ${COMMIT_HASH}`]) {
      const report = scan(value);
      expect(report.total, value).toBe(0);
      expect(report.uncertain, value).toBe(0);
    }
  });

  it("is unsure about a long mixed token nobody claimed, but not about a path or a link", () => {
    expect(MIXED_40).toHaveLength(40);
    expect(scan(`value ${MIXED_40}`).uncertain).toBe(1);
    expect(scan(`D:/builds/${MIXED_40}/out.txt`).uncertain).toBe(0);
    expect(scan(`https://example.com/a/${MIXED_40}`).uncertain).toBe(0);
    expect(scan("An ordinary sentence about package scripts and migrations.").uncertain).toBe(0);
  });

  it("reports counts only, never a value", () => {
    for (const kind of SECRET_KINDS) {
      const report = scan(PLANTED[kind]);
      const shown = JSON.stringify(report);
      expect(shown).not.toContain("FAKE");
      expect(shown).not.toContain("4111");
      expect(shown).not.toContain("123456");
      expect(Object.keys(report).sort()).toEqual(["counts", "total", "uncertain"]);
    }
  });
});

describe("redact and persistable", () => {
  it("replaces each hit with a named placeholder and keeps the rest", () => {
    const out = redact("card 4111 1111 1111 1111 on file");
    expect(out.text).toBe("card [redacted:card-number] on file");
    expect(out.report.counts).toEqual({ "card-number": 1 });
    expect(redact(PLANTED["connection-string"]).text).toContain("[redacted:connection-string]");
    expect(redact(PLANTED["connection-string"]).text).not.toContain("FAKE");
  });

  it("refuses, rather than guesses, when it is unsure", () => {
    expect(() => redact(`value ${MIXED_40}`)).toThrow(PayloadRefusedError);
    expect(() => persistable({ note: `value ${MIXED_40}` }, "replace")).toThrow(/Not saved/);
    expect(() => persistable(`value ${MIXED_40}`, "refuse")).toThrow(/Not saved/);
  });

  it("works deep over objects and arrays, on the plain form of every string", () => {
    const zeroWidth = String.fromCharCode(0x200b);
    const hidden = `AKIA${zeroWidth}FAKEFAKEFAKEFAKE`;
    const replaced = persistable({ a: [{ b: `key ${hidden}` }], n: 3, ok: true }, "replace");
    expect(replaced.value).toEqual({ a: [{ b: "key [redacted:api-key]" }], n: 3, ok: true });
    expect(replaced.report.total).toBe(1);
    expect(() => persistable({ a: [{ b: `key ${hidden}` }] }, "refuse")).toThrow(/Not saved/);
    expect(persistable({ a: "plain  text" }, "refuse").value).toEqual({ a: "plain text" });
  });
});

describe("persistence boundaries", () => {
  it("audit detail: a planted value is replaced before it is written", () => {
    const dir = tmpDir();
    const db = openDb(path.join(dir, DB_FILENAME));
    audit(db, "owner", "test.event", "x", {
      reason: "rotated because password=FAKEhunter2xyz leaked",
      odd: `value ${MIXED_40}`,
    });
    const rows = db.sqlite.prepare("SELECT detail FROM audit_event").all();
    db.close();
    expect(JSON.stringify(rows)).not.toContain("FAKEhunter2xyz");
    expect(rawStore(dir)).not.toContain("FAKEhunter2xyz");
    expect(rawStore(dir)).not.toContain(MIXED_40);
  });

  it("a session payload with a card or ID number is refused like any other secret", () => {
    const brain = testBrain();
    const cwd = tmpDir();
    const at = { cwd, hostSession: { host: "mcp", id: "s1" } };
    expect(() =>
      brain.service.reportCheckpoint({ ...at, kind: "progress", summary: PLANTED["card-number"] }),
    ).toThrow(/looks like a secret/);
    expect(() =>
      brain.service.noteActivity({ ...at, topic: "ids", asked: PLANTED["id-number"] }),
    ).toThrow(/looks like a secret/);
    // Refused before anything was opened: there is no store at all.
    expect(fs.existsSync(brain.storeDir)).toBe(false);
  });

  it("an evidence pointer keeps its place but loses a credential in it", () => {
    const brain = testBrain();
    const cwd = tmpDir();
    const result = brain.service.submitProposal({
      cwd,
      hostSession: { host: "mcp", id: "s1" },
      input: {
        kind: "new-entry",
        sourceClass: "observed",
        reason: "seen while deploying",
        entry: {
          type: "fact",
          scope: "instance",
          text: "The report database is reached through the reporting replica.",
          triggers: ["report database"],
        },
        evidence: [
          { kind: "tool", pointer: "postgres://report:FAKE-Passw0rd-0000@db.internal/erp" },
        ],
      },
    });
    expect(result.outcome).toBe("queued");
    const queued = brain.service.ownerQueue();
    expect(queued[0]?.proposal?.evidence[0]?.pointer).toContain("[redacted:connection-string]");
    expect(rawStore(brain.storeDir)).not.toContain("FAKE-Passw0rd-0000");
  });
});
