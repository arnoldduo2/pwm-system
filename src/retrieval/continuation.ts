import { randomBytes } from "node:crypto";

export interface ContinuationBinding {
  readonly taskDigest: string;
  /** The registered project of the asking session's folder. */
  readonly cwdProjectId: string | null;
  /** The project the result is about: the folder's own, or the one looked up. */
  readonly projectId: string | null;
  readonly area: string | null;
  readonly session: string | null;
  /** The folder the result was made from. Not compared: a later call may give no folder. */
  readonly origin?: { readonly cwd: string; readonly claimedCwd?: string | undefined };
}

export interface ContinuationPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
  readonly complete: boolean;
}

interface Stored<T> {
  readonly binding: ContinuationBinding;
  readonly items: readonly T[];
  /** The handle of each page issued so far, with the position it starts at. */
  readonly pages: Map<string, number>;
  readonly expiresAt: number;
}

/**
 * An in-process continuation store for bounded retrieval demos.
 * Handles are opaque and never contain record ids or scope data.
 */
export class ContinuationStore<T> {
  private readonly records = new Set<Stored<T>>();

  public constructor(
    private readonly ttlMs = 600_000,
    private readonly now = () => Date.now(),
    private readonly maxRecords = 64,
  ) {}

  /** Records currently held: one per start, however many pages were read. */
  public get size(): number {
    return this.records.size;
  }

  /** Hold items for paging. The handle's first page starts at the first item. */
  public start(binding: ContinuationBinding, items: readonly T[]): string {
    this.evictExpired();
    const expiresAt = this.now() + this.ttlMs;
    const stored: Stored<T> = { binding, items, pages: new Map(), expiresAt };
    this.records.add(stored);
    // A set iterates in insertion order, so the first value is the oldest record.
    for (const oldest of this.records) {
      if (this.records.size <= this.maxRecords) break;
      this.records.delete(oldest);
    }
    return this.handleAt(stored, 0);
  }

  /** What the handle's result was made for. */
  public bindingOf(handle: string): ContinuationBinding {
    return this.find(handle).stored.binding;
  }

  public next(handle: string, binding: ContinuationBinding, pageSize: number): ContinuationPage<T> {
    const { stored, position } = this.find(handle);
    if (!sameBinding(stored.binding, binding)) {
      throw new Error("continuation does not belong to this task or scope; restart the search");
    }
    const size = this.validPageSize(pageSize);
    const items = stored.items.slice(position, position + size);
    const end = position + items.length;
    if (end >= stored.items.length) return { items, next: null, complete: true };
    return { items, next: this.handleAt(stored, end), complete: false };
  }

  private find(handle: string): { stored: Stored<T>; position: number } {
    this.evictExpired();
    for (const stored of this.records) {
      const position = stored.pages.get(handle);
      if (position !== undefined) return { stored, position };
    }
    throw new Error("continuation is expired or unknown; restart the search");
  }

  /** The same position of the same record always has the same handle. */
  private handleAt(stored: Stored<T>, position: number): string {
    for (const [handle, at] of stored.pages) {
      if (at === position) return handle;
    }
    const handle = randomBytes(24).toString("base64url");
    stored.pages.set(handle, position);
    return handle;
  }

  private evictExpired(): void {
    const now = this.now();
    for (const stored of this.records) {
      if (stored.expiresAt <= now) this.records.delete(stored);
    }
  }

  private validPageSize(size: number): number {
    if (!Number.isInteger(size) || size < 1 || size > 128)
      throw new Error("page size must be 1..128");
    return size;
  }
}

function sameBinding(a: ContinuationBinding, b: ContinuationBinding): boolean {
  return (
    a.taskDigest === b.taskDigest &&
    a.cwdProjectId === b.cwdProjectId &&
    a.projectId === b.projectId &&
    a.area === b.area &&
    a.session === b.session
  );
}
