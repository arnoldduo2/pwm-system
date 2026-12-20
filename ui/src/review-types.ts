import type { Ref } from "../../src/ui/types";

/**
 * The replies of the review routes, as far as the page reads them. The server builds them from
 * its own domain types; only the fields used here are named.
 */
export interface ReviewItem {
  readonly id: number;
  /** discovery: a proposal waits. mark: a harmful or contested mark. flag: a failed check. */
  readonly kind: string;
  readonly reason: string;
  readonly state: string;
  readonly escalation: string | null;
  readonly projectId: string | null;
  readonly entryId: string | null;
  readonly proposalId: number | null;
  /** One line about the item; names no words of a sensitive entry. */
  readonly headline: string;
  readonly createdAt?: string;
  /** Its entry or proposal holds a sensitive entry's words. */
  readonly sensitive: boolean;
}

export interface Assessment {
  readonly id: number;
  readonly verdict: string;
  /** Empty when the item is sensitive. */
  readonly reasoning: string;
  readonly assessor: string;
  readonly createdAt: string;
}

export interface ReviewDetail {
  readonly item: ReviewItem & { readonly assessments?: readonly Assessment[] };
  /** Where the entry or proposal came from, in the store's words. */
  readonly why: { readonly origin?: string } | null;
  readonly proposal: {
    readonly kind: string;
    readonly status: string;
    readonly targetEntryId: string | null;
    readonly payload?: {
      readonly reason?: string;
      readonly entry?: { readonly type?: string; readonly text?: string };
      readonly patch?: { readonly text?: string };
    };
  } | null;
}

export interface DisputeRow {
  readonly id: number;
  readonly a: Ref;
  readonly b: Ref;
  readonly openedAt: string;
}

export interface FindingRow {
  readonly proposalId: number;
  readonly type: string;
  readonly text: string;
  readonly host: string | null;
  readonly when: string;
  readonly verified: boolean;
  /** The id of an entry it disagrees with. */
  readonly contradicts: string | null;
  readonly projectId: string;
}

export interface Rows<Row> {
  readonly rows: readonly Row[];
  readonly page: number;
  readonly pages: number;
  readonly total: number;
}
