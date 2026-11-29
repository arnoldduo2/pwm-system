import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { refreshMemoryFiles } from "../src/artifacts/memory-files.js";
import { persistable, redact } from "../src/safety/redact.js";
import { looksSecret } from "../src/safety/secrets.js";
import { getProject } from "../src/storage/store.js";
import { cleanup } from "./helpers.js";
import { learningWorld } from "./learning-world.js";

// Strings that an unreviewed change let through the secret check. All values are fake.

afterEach(cleanup);

const LEAKS = [
  "PASS: (note FAKEzebra99X",
  "DB PASS: (admin FAKEzebra99X",
  "SMTP Pass: (new FAKEzebra99X",
  "PASS: (a) FAKEzebra99X",
  "Pass: (Correct horse battery staple)",
  "Pass: correct-horse flow",
];

describe("the secret check rejects what it rejected before", () => {
  it.each(LEAKS)("rejects: %s", (line) => {
    expect(looksSecret(line)).toBe(true);
    expect(looksSecret(`Some words.\n\n${line}\n`)).toBe(true);
    // Refusing boundaries refuse it; the replacing one reports the hit.
    expect(() => persistable(line, "refuse")).toThrow();
    expect(redact(line).report.total).toBeGreaterThan(0);
  });

  it("keeps a document holding one as a pointer only", () => {
    const w = learningWorld();
    const dir = path.join(w.shop, "docs");
    fs.mkdirSync(dir, { recursive: true });
    LEAKS.forEach((line, i) => {
      fs.writeFileSync(path.join(dir, `note-${String(i)}.md`), `# Note\n\n${line}\n`);
    });
    w.withDb((db) => {
      const shop = getProject(db, "shop");
      if (shop === null) throw new Error("no shop");
      refreshMemoryFiles(db, w.storeDir, shop);
    });
    const artifacts = w.service.listArtifacts({ cwd: w.shop });
    expect(artifacts).toHaveLength(LEAKS.length);
    for (const a of artifacts) {
      expect(a.status).toBe("pointer-only");
      expect(w.service.getArtifact({ id: a.id, cwd: w.shop }).text).toBe("");
    }
    expect(w.rawStore()).not.toContain("FAKEzebra99X");
    expect(w.rawStore()).not.toContain("battery staple");
  });
});
