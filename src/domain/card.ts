export interface CardDecision {
  readonly id: string;
  readonly text: string;
  readonly effectiveAt: string;
  readonly disputed?: boolean;
  /** Approved, and in force only from `effectiveAt`. */
  readonly pending?: boolean;
  /** Replaced by a decision that is not yet in force: this one holds until then. */
  readonly until?: string;
}

/** What a new agent is handed about a project before it asks anything. */
export interface ClassCard {
  readonly project: string;
  readonly purpose: string;
  readonly stack: readonly string[];
  readonly locations: readonly string[];
  readonly decisions: readonly CardDecision[];
  readonly constraints: readonly {
    id: string;
    text: string;
    critical: boolean;
    /** Something stored disagrees with it, and the owner has not settled which holds. */
    disputed?: boolean;
  }[];
  /** Items left out for size or for the length of a list. */
  readonly omitted: number;
  /** Critical constraints not written out above: read each with get_entry. */
  readonly omittedCritical: readonly string[];
}
