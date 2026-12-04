/** What a new agent is handed about a project before it asks anything. */
export interface ClassCard {
  readonly project: string;
  readonly purpose: string;
  readonly stack: readonly string[];
  readonly locations: readonly string[];
  readonly decisions: readonly { id: string; text: string; effectiveAt: string }[];
  readonly constraints: readonly { id: string; text: string; critical: boolean }[];
  /** Items left out for size or for the length of a list. */
  readonly omitted: number;
  /** Critical constraints not written out above: read each with get_entry. */
  readonly omittedCritical: readonly string[];
}
