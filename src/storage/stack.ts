/** What the owner says a project is built with: a few short words, shown on its class card. */
import { isClean, scan } from "../safety/redact.js";
import { plain } from "../safety/text.js";
import { withTransaction, type BrainDb } from "./db.js";
import { audit, getProject, NotFoundError } from "./store.js";

const MAX_ITEMS = 12;
const MAX_ITEM = 60;

export function setStack(db: BrainDb, projectId: string, items: readonly string[]): string[] {
  const wanted = [...new Set(items.map((i) => plain(i).replace(/\s+/g, " ").trim()))].filter(
    (i) => i !== "",
  );
  if (wanted.length > MAX_ITEMS || wanted.some((i) => i.length > MAX_ITEM || !isClean(scan(i)))) {
    throw new Error(
      `Not saved: at most ${String(MAX_ITEMS)} items of at most ${String(MAX_ITEM)} characters, without secrets.`,
    );
  }
  return withTransaction(db, () => {
    if (getProject(db, projectId) === null) throw new NotFoundError(`Project ${projectId}`);
    db.sqlite.prepare("DELETE FROM project_stack WHERE project_id = ?").run(projectId);
    const add = db.sqlite.prepare("INSERT INTO project_stack (project_id, item) VALUES (?, ?)");
    for (const item of wanted) add.run(projectId, item);
    audit(db, "owner", "project.stack", projectId);
    return wanted.sort();
  });
}
