/** Where a decision is in its life. Derived when it is read, never stored as a state. */
export type DecisionState =
  "proposed" | "approved" | "active" | "superseded" | "reversed" | "rejected";

export interface DecisionView {
  /** The entry id, or `p<number>` for one that is only a proposal. */
  readonly ref: string;
  readonly state: DecisionState;
  readonly rationale: string;
  /** When it takes or took effect. Null for a proposal that names no date. */
  readonly effectiveAt: string | null;
  readonly text: string;
}
