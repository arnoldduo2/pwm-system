import type { ProposalRow, ProposalStatusName } from "../../src/ui/types";

/** What the Proposals page needs around the server's `ProposalRow`: its tabs and the reply. */
export type { ProposalRow };

/** The four tabs of the Proposals page. */
export type ProposalTab = "pending" | "approved" | "rejected" | "withdrawn";

/**
 * The one place that maps a tab onto the status the route is asked for (and the key its count
 * comes back under). The store's names are `open`, `approved`, `rejected` and `withdrawn`.
 */
export const PROPOSAL_TABS: readonly {
  readonly tab: ProposalTab;
  readonly label: string;
  readonly status: ProposalStatusName;
}[] = [
  { tab: "pending", label: "Pending", status: "open" },
  { tab: "approved", label: "Approved", status: "approved" },
  { tab: "rejected", label: "Rejected", status: "rejected" },
  { tab: "withdrawn", label: "Withdrawn", status: "withdrawn" },
];

/** The reply of `GET /api/proposals?project=<id>&status=<status>&page=<n>`. */
export interface ProposalReply {
  readonly rows: ProposalRow[];
  readonly page: number;
  readonly pages: number;
  /** Rows matching the asked status, over all pages. */
  readonly total: number;
  /** Rows per status, whatever status was asked for, keyed as in `PROPOSAL_TABS`. */
  readonly counts: Readonly<Record<ProposalStatusName, number>>;
}
