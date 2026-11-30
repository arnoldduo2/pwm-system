import { randomBytes } from "node:crypto";

export interface ContinuationBinding {
  readonly taskDigest: string;
  /** The registered project of the asking session's folder. */
  readonly cwdProjectId: string | null;
  /** The project the result is about: the folder's own, or the one looked up. */
  readonly projectId: string | null;
  readonly area: string | null;
  readonly session: string | null;
}

export interface ContinuationPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
  readonly complete: boolean;
}

interface Stored<T> {
  readonly binding: ContinuationBinding;
  readonly items: readonly T[];
  readonly position: number;
  readonly expiresAt: number;
}

/**
 * An in-process continuation store for bounded retrieval demos.
 * Handles are opaque and never contain record ids or scope data.
 */
export class ContinuationStore<T> {
  private readonly values = new Map<string, Stored<T>>();

  public constructor(
    private readonly ttlMs = 600_000,
    private readonly now = () => Date.now(),
    private readonly maxHandles = 64,
  ) {}

  /** Handles currently held. */
  public get size(): number {
    return this.values.size;
  }

  /** Hold items for paging. The handle's first page starts at the first item. */
  public start(binding: ContinuationBinding, items: readonly T[]): string {
    return this.issue({ binding, items, position: 0, expiresAt: this.now() + this.ttlMs });
  }

  public next(handle: string, binding: ContinuationBinding, pageSize: number): ContinuationPage<T> {
    this.evictExpired();
    const stored = this.values.get(handle);
    if (stored === undefined) {
      throw new Error("continuation is expired or unknown; restart the search");
    }
    if (!sameBinding(stored.binding, binding)) {
      throw new Error("continuation does not belong to this task or scope; restart the search");
    }
    const size = this.validPageSize(pageSize);
    const items = stored.items.slice(stored.position, stored.position + size);
    const position = stored.position + items.length;
    if (position >= stored.items.length) return { items, next: null, complete: true };
    const next = this.issue({ ...stored, position, expiresAt: this.now() + this.ttlMs });
    return { items, next, complete: false };
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [handle, stored] of this.values) {
      if (stored.expiresAt <= now) this.values.delete(handle);
    }
  }

  private issue(value: Stored<T>): string {
    this.evictExpired();
    const handle = randomBytes(24).toString("base64url");
    this.values.set(handle, value);
    // A map iterates in insertion order, so the first key is the oldest handle.
    for (const oldest of this.values.keys()) {
      if (this.values.size <= this.maxHandles) break;
      this.values.delete(oldest);
    }
    return handle;
  }

  private validPageSize(size: number): number {
    if (!Number.isInteger(size) || size < 1 || size > 128) throw new Error("page size must be 1..128");
    return size;
  }
}

function sameBinding(a: ContinuationBinding, b: ContinuationBinding): boolean {
  return a.taskDigest === b.taskDigest && a.cwdProjectId === b.cwdProjectId &&
    a.projectId === b.projectId && a.area === b.area && a.session === b.session;
}
