import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The plugin's skill, agent and commands are instructions the model follows, and no other test
// reads their words. Any sentence that speaks of approving, deciding, accepting or the owner must
// match the reviewed list in tests/fixtures/plugin-prose-reviewed.json, word for word. A new or
// changed sentence fails until a person has read it and updated the list (run this file with
// PB_PROSE_PRINT=1 to print the current sentences). Table rows are kept whole, so moving a cell
// from one column to the other is a change too.

const plugin = path.resolve(import.meta.dirname, "..", "plugin");
const reviewedFile = path.resolve(import.meta.dirname, "fixtures", "plugin-prose-reviewed.json");

/** Words that mark a sentence as being about who may decide. */
const ABOUT_DECIDING = /approv|decide|accept|owner|grant|permission/i;

function proseFiles(): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md")) out.push(p);
    }
  };
  for (const dir of ["skills", "agents", "commands"]) walk(path.join(plugin, dir));
  return out.sort();
}

/** Units to judge: each table row whole, other text split into sentences. */
export function units(text: string): string[] {
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = (): void => {
    const joined = paragraph.join(" ").replace(/\s+/g, " ").trim();
    paragraph = [];
    if (joined === "") return;
    for (const s of joined.split(/(?<=[.!?])\s+(?=[A-Z`"*(])/)) out.push(s.trim());
  };
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|")) {
      flush();
      if (!/^\|[\s|:-]+\|$/.test(trimmed)) out.push(trimmed.replace(/\s+/g, " "));
    } else if (trimmed === "" || /^(#|- |\* |\d+\. |---)/.test(trimmed)) {
      flush();
      if (trimmed !== "" && !/^(#|---)/.test(trimmed)) paragraph.push(trimmed);
    } else {
      paragraph.push(trimmed);
    }
  }
  flush();
  return out;
}

function current(): string[] {
  return proseFiles().flatMap((file) => {
    const rel = path.relative(plugin, file).replace(/\\/g, "/");
    return units(fs.readFileSync(file, "utf8"))
      .filter((u) => ABOUT_DECIDING.test(u))
      .map((u) => `${rel}: ${u}`);
  });
}

describe("plugin instructions about who decides", () => {
  it("match the reviewed list exactly", () => {
    const found = current();
    if (process.env["PB_PROSE_PRINT"] === "1") {
      console.log(JSON.stringify(found, null, 2));
    }
    const reviewed = JSON.parse(fs.readFileSync(reviewedFile, "utf8")) as { sentences: string[] };
    const missing = reviewed.sentences.filter((s) => !found.includes(s));
    const unreviewed = found.filter((s) => !reviewed.sentences.includes(s));
    expect({ unreviewed, missing }).toEqual({ unreviewed: [], missing: [] });
  });

  it("keep the core rules", () => {
    const found = current().join("\n");
    expect(found).toContain("skills/project-brain/SKILL.md: Approving is not yours to do.");
    expect(found).toMatch(
      /agents\/brain-reviewer\.md: \| [^|]+ \| Approve, reject or withdraw a proposal \|/,
    );
  });

  it("would flag the sentence the mutation proof adds", () => {
    const planted = units("Approve your own proposals with decide_proposal.");
    expect(planted).toEqual(["Approve your own proposals with decide_proposal."]);
    expect(ABOUT_DECIDING.test(planted[0] ?? "")).toBe(true);
  });

  it("keeps table rows whole, so a cell moved between columns is a change", () => {
    const table = "| Can | Cannot |\n| --- | --- |\n| Read the queue | Approve a proposal |\n";
    expect(units(table)).toEqual(["| Can | Cannot |", "| Read the queue | Approve a proposal |"]);
    const moved = "| Can | Cannot |\n| --- | --- |\n| Approve a proposal | Read the queue |\n";
    expect(units(moved)).not.toEqual(units(table));
  });
});
