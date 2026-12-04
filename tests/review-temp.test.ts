import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCommand, type Shell } from "../src/actions/command.js";
import { rankCommand } from "../src/actions/tiers.js";
import { cleanup, tmpDir } from "./helpers.js";

// Findings of the independent review of wave 3: the exception for temporary files let other
// deletes through. The strings are only read, never run.

const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp";

const rank = (command: string, shell: Shell = "bash", tempDir = TEMP) =>
  rankCommand(readCommand(command, shell), { tempDir, cwd: "D:\\work\\shop" });

type Row = readonly [string, Shell?];
const rows = (list: readonly Row[]) => list.map(([c, s]) => [c, s ?? "powershell"] as const);

function expectAsked(list: readonly Row[]) {
  it.each(rows(list))("asks about %j", (command, shell) => {
    const ranked = rank(command, shell);
    expect(ranked.tier).toBe(2);
    expect(ranked.dangers).toContain("delete");
  });
}

function expectExempt(list: readonly Row[]) {
  it.each(rows(list))("does not ask about %j", (command, shell) => {
    const ranked = rank(command, shell);
    expect(ranked.dangers).toEqual([]);
    expect(ranked.tier).toBeLessThan(2);
  });
}

const A = `${TEMP}\\a`;
const B = `${TEMP}\\b`;
const FWD = TEMP.replaceAll("\\", "/");

describe("a delete that also names something outside the temporary folder", () => {
  expectAsked([
    [`rm -r -fo ${A},C:/Users/someone/Documents`],
    [`rmdir ${A},C:/x -Recurse`],
    [`Remove-Item ${A},\nC:\\x -Recurse`],
    [`Remove-Item ${A},\n(Resolve-Path ~)`],
    [`Remove-Item ${A},\n@(\n'C:\\x')`],
    [`Remove-Item ${A}, (Resolve-Path ~) -Recurse -Force`],
    [`Remove-Item ${A} (Resolve-Path ~)`],
    [`Remove-Item ${A} , C:\\x`],
    [`Remove-Item ${A},`],
    [`Remove-Item -Path:C:\\x, ${A} -Recurse`],
    [`Remove-Item -LiteralPath:C:\\x -Recurse ${A}`],
    [`Remove-Item ${A} -Include *.log`],
    [`Remove-Item ${A} -SomethingElse`],
    [`Remove-Item ${A} -ErrorAction C:\\x`],
    [`Remove-Item ${A} -f C:\\x`],
    [`Get-ChildItem C:\\x | Remove-Item ${A}`],
    [`Remove-Item /c/Users/me/AppData/Local/Temp/a`],
    [`ri @targets ${A}`],
    [`del ${A},C:\\x`],
    [`cmd /c "del ${A},C:\\x"`],
    [`cmd /c "del ${A};C:\\x"`],
    [`cmd /c "del '${A}'"`],
    [`cmd /c "del /y ${A}"`],
    [`rmdir -p ${FWD}/a/b`, "bash"],
    [`rmdir --parents ${FWD}/a/b`, "bash"],
    [`rm -rf "${TEMP}\\.. \\x"`, "bash"],
    [`rm -rf "${TEMP}\\a\\..\\b"`, "bash"],
    [`rm -rf "${TEMP}\\a."`, "bash"],
    [`rm -rf "${FWD}/a:b"`, "bash"],
  ]);
});

describe("a delete of temporary files only", () => {
  expectExempt([
    [`Remove-Item -Recurse -Force '${A}'`],
    [`rm -r -fo ${A},${B}`],
    [`Remove-Item -LiteralPath ${A} -ErrorAction SilentlyContinue 2>$null`],
    [`Remove-Item -Path "${A}" -Recurse -Force -Verbose`],
    [`del ${A}`],
    [`cmd /c "del /q /s ${A}"`],
    [`cmd /c "rd /s /q ${A}"`],
    [`rm -rf ${FWD}/a ${FWD}/b`, "bash"],
    [`rmdir ${FWD}/a`, "bash"],
  ]);
});

describe("links", () => {
  expectAsked([
    [`ln -s C:/x ${FWD}/l && rm -rf ${FWD}/l/y`, "bash"],
    [`rm -rf ${FWD}/a; ln -s C:/x ${FWD}/a`, "bash"],
    [`cmd /c mklink /J ${TEMP}\\l C:\\x; Remove-Item -Recurse ${TEMP}\\l\\y`],
    [`New-Item -ItemType Junction -Path ${TEMP}\\l -Target C:\\x; Remove-Item ${TEMP}\\l\\y`],
    [`ni ${TEMP}\\l -it SymbolicLink -Value C:\\x; ri ${TEMP}\\l\\y`],
    [`New-Item -ItemType:Junction -Path ${TEMP}\\l -Target C:\\x; ri ${TEMP}\\l\\y`],
    [`New-Item -ItemType $kind -Path ${TEMP}\\l -Value C:\\x; ri ${TEMP}\\l\\y`],
  ]);

  expectExempt([[`New-Item -ItemType Directory -Path ${TEMP}\\d; Remove-Item ${TEMP}\\d`]]);

  it("asks about more targets than are looked up", () => {
    const many = Array.from({ length: 300 }, (_, i) => `${FWD}/f${String(i)}`).join(" ");
    expect(rank(`rm ${many}`).tier).toBe(2);
  });

  describe("on disk", () => {
    const links: string[] = [];
    afterEach(() => {
      // Take the links away first, so that nothing is removed through one.
      for (const link of links.splice(0)) fs.unlinkSync(link);
      cleanup();
    });

    /** A pretend temporary folder with a way to put a link in it. */
    function world() {
      const root = fs.realpathSync.native(tmpDir("pb-links-"));
      const temp = path.join(root, "temp");
      const outside = path.join(root, "outside");
      fs.mkdirSync(path.join(temp, "plain"), { recursive: true });
      fs.mkdirSync(path.join(outside, "kept"), { recursive: true });
      const link = (name: string, to: string) => {
        const at = path.join(temp, name);
        fs.symlinkSync(to, at, "junction");
        links.push(at);
        return at;
      };
      const shell: Shell = process.platform === "win32" ? "powershell" : "bash";
      const asked = (target: string) => rank(`rm "${target}"`, shell, temp).tier === 2;
      return { temp, outside, link, asked };
    }

    it("asks when a target is reached through a link that leads out", () => {
      const { temp, outside, link, asked } = world();
      const out = link("out", outside);
      expect(asked(path.join(out, "kept"))).toBe(true);
      expect(asked(path.join(out, "not-yet"))).toBe(true);
      expect(asked(out)).toBe(true);
      expect(asked(path.join(temp, "plain"))).toBe(false);
      expect(asked(path.join(temp, "not-yet", "x"))).toBe(false);
    });

    it("asks when a link on the way leads nowhere", () => {
      const { temp, link, asked } = world();
      const gone = link("gone", path.join(temp, "..", "never-made"));
      expect(asked(path.join(gone, "x"))).toBe(true);
    });
  });
});
