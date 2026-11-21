/**
 * Read an exported Markdown file back. The export is one way; an edit to it returns only as a
 * proposal the owner approves. This module parses one file into the blocks it holds and writes
 * nothing: what becomes of each block is decided by the service.
 */

export interface ImportedBlock {
  readonly id: string;
  /** The revision printed in the file: the one the edit was made against. */
  readonly revision: number | null;
  readonly triggers: readonly string[] | null;
  readonly verify: string | null;
  /** Null when the file does not carry the text (sensitive or deleted entries). */
  readonly text: string | null;
}

const HEADING = /^### (\S+)\s*$/;
const WITHHELD = new Set(["_Deleted._", "_Sensitive: not exported._"]);

export function parseExport(markdown: string): ImportedBlock[] {
  const start = markdown.charCodeAt(0) === 0xfeff ? 1 : 0;
  const lines = markdown.slice(start).split(/\r?\n/);
  const blocks: ImportedBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const heading = HEADING.exec(lines[index] ?? "");
    index += 1;
    if (heading === null) continue;
    const id = heading[1] ?? "";
    let revision: number | null = null;
    let triggers: string[] | null = null;
    let verify: string | null = null;
    // The bullet lines the export writes under the heading, after one blank line.
    while (index < lines.length && (lines[index] ?? "").trim() === "") index += 1;
    while (index < lines.length && (lines[index] ?? "").startsWith("- ")) {
      const bullet = (lines[index] ?? "").slice(2);
      const rev = /(?:^|; )revision: (\d+)\s*$/.exec(bullet);
      if (rev !== null) revision = Number(rev[1]);
      else if (bullet.startsWith("triggers: ")) {
        triggers = bullet
          .slice("triggers: ".length)
          .split(" | ")
          .map((t) => t.trim())
          .filter((t) => t !== "");
      } else if (bullet.startsWith("verify: ")) verify = bullet.slice("verify: ".length).trim();
      index += 1;
    }
    const body: string[] = [];
    while (index < lines.length && !/^#{1,3} /.test(lines[index] ?? "")) {
      body.push(lines[index] ?? "");
      index += 1;
    }
    const shown = body.join("\n").trim();
    blocks.push({ id, revision, triggers, verify, text: WITHHELD.has(shown) ? null : shown });
  }
  return blocks;
}
