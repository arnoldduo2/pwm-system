/** How a skill has done: where it came from and how its recent uses went. */
export type SkillStanding = "untried" | "mixed" | "proven" | "poor";
export type SkillOutcome = "success" | "failed";

export const SKILL_OUTCOMES: readonly SkillOutcome[] = ["success", "failed"];

export const MAX_SKILL_NOTE = 200;

export interface SkillRecord {
  readonly origin: string;
  /** Counted runs, all of them. */
  readonly uses: number;
  readonly lastUsed: string | null;
  /** Of the recent runs the standing is judged on. */
  readonly succeeded: number;
  readonly failed: number;
  /** Notes of recent runs: those of the project asking, and the owner's. */
  readonly recentNotes: readonly string[];
  /** What the notes above are worth. */
  readonly notesAre: string;
  readonly ownerNote: string;
  readonly standing: SkillStanding;
}

export type SkillSummary = Pick<SkillRecord, "uses" | "succeeded" | "failed" | "standing">;

export interface SkillRequest {
  readonly entryId: string;
  readonly outcome: string;
  readonly note?: string | undefined;
  /** A report sourced from content that was only read is refused. Default "observed". */
  readonly sourceClass?: string | undefined;
}

export type SkillReport =
  | { readonly outcome: "recorded"; readonly record: SkillRecord }
  | { readonly outcome: "refused"; readonly note: string };
