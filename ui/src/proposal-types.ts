import type { Ref } from "../../src/ui/types";

/**
 * The contract of `GET /api/proposals?project=<id>&status=<status>&page=<n>`, as the server
 * session fixed it. These types live here until the server's `ProposalRow` reaches this branch.
 */

/** The four tabs of the Proposals page. */
export type ProposalTab = "pending" | "approved" | "rejected" | "withdrawn";

/**
 * The one place that maps a tab onto the status the route is asked for (and the key its count
 * comes back under). The store's names are `open`, `approved`, `rejected` and `withdrawn`.
 */
export const PROPOSAL_TABS: readonly {
  readonly tab: ProposalTab;
  readonly label: string;
  readonly status: string;
}[] = [
  { tab: "pending", label: "Pending", status: "open" },
  { tab: "approved", label: "Approved", status: "approved" },
  { tab: "rejected", label: "Rejected", status: "rejected" },
  { tab: "withdrawn", label: "Withdrawn", status: "withdrawn" },
];

export interface ProposalRow {
  readonly id: number;
  /** The kind of entry proposed: decision, fact, procedure, constraint… */
  readonly kind: string;
  readonly status: string;
  /** True when the proposal's text or its target is sensitive: `text` is then null. */
  readonly sensitive: boolean;
  /** It belongs to a private project. */
  readonly private: boolean;
  readonly text: string | null;
  /** The entry it would change; null when it proposes a new entry. May be marked `missing`. */
  readonly target: Ref | null;
  /** The session that raised it; null when there was none. May be marked `missing`. */
  readonly session: Ref | null;
  readonly host: string | null;
  readonly projectId: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  /** The owner's decision on it was undone later. */
  readonly undone: boolean;
}

export interface ProposalReply {
  readonly rows: ProposalRow[];
  readonly page: number;
  readonly pages: number;
  /** Rows matching the asked status, over all pages. */
  readonly total: number;
  /** Rows per status, whatever status was asked for, keyed as in `PROPOSAL_TABS`. */
  readonly counts: Readonly<Record<string, number>>;
}
