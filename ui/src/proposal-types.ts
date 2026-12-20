import type { Ref } from "../../src/ui/types";

/**
 * The contract of `GET /api/proposals?project=<id>&status=<status>&page=<n>`. The route is not
 * built yet; these types live here, not in the server's types, until it is.
 */

/** The four tabs of the Proposals page. */
export type ProposalTab = "pending" | "approved" | "rejected" | "withdrawn";

/**
 * The one place that maps a tab onto the status the route is asked for (and the key its count
 * comes back under). If the store's names differ, e.g. `open` for pending, change `status` here.
 */
export const PROPOSAL_TABS: readonly {
  readonly tab: ProposalTab;
  readonly label: string;
  readonly status: string;
}[] = [
  { tab: "pending", label: "Pending", status: "pending" },
  { tab: "approved", label: "Approved", status: "approved" },
  { tab: "rejected", label: "Rejected", status: "rejected" },
  { tab: "withdrawn", label: "Withdrawn", status: "withdrawn" },
];

export interface ProposalRow {
  readonly id: string;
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
  readonly decidedAt?: string | null;
  readonly reason?: string | null;
}

export interface ProposalReply {
  readonly items: ProposalRow[];
  /** Rows matching the asked status, over all pages. */
  readonly total: number;
  /** Rows per status, keyed by the status names of `PROPOSAL_TABS`. */
  readonly counts: Readonly<Record<string, number>>;
  readonly page: number;
}

export const PROPOSAL_PAGE_SIZE = 50;
