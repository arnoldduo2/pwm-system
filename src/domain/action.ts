/** Shared shapes of wave 3: what a command does, and how much care it needs. */

/** 0 reads, 1 changes something the host already shows or asks about, 2 is asked about here. */
export type Tier = 0 | 1 | 2;

export type Danger = "delete" | "publish" | "send" | "pay" | "system-install";

export interface Ranked {
  readonly tier: Tier;
  readonly dangers: readonly Danger[];
}
