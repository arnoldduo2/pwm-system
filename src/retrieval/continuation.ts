import { randomBytes } from "node:crypto";

export interface ContinuationBinding {
  readonly taskDigest: string;
  readonly projectId: string | null;
  readonly area: string | null;
  readonly types: readonly string[];
  readonly revision: number;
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

  public constructor(private readonly ttlMs = 60_000, private readonly now = () => Date.now()) {}

  public start(binding: ContinuationBinding, items: readonly T[], pageSize: number): ContinuationPage<T> {
    const size = this.validPageSize(pageSize);
    const first = items.slice(0, size);
    if (first.length >= items.length) return { items: first, next: null, complete: true };
    const handle = this.issue({ binding, items, position: first.length, expiresAt: this.now() + this.ttlMs });
    return { items: first, next: handle, complete: false };
  }

  public next(handle: string, binding: ContinuationBinding, pageSize: number): ContinuationPage<T> {
    const stored = this.values.get(handle);
    if (stored === undefined || stored.expiresAt <= this.now()) {
      this.values.delete(handle);
      throw new Error("continuation is expired or unknown; restart the search");
    }
    if (!sameBinding(stored.binding, binding)) {
      throw new Error("continuation does not belong to this task or scope; restart the search");
    }
    this.values.delete(handle);
    const size = this.validPageSize(pageSize);
    const items = stored.items.slice(stored.position, stored.position + size);
    const position = stored.position + items.length;
    if (position >= stored.items.length) return { items, next: null, complete: true };
    const next = this.issue({ ...stored, position, expiresAt: this.now() + this.ttlMs });
    return { items, next, complete: false };
  }

  private issue(value: Stored<T>): string {
    const handle = randomBytes(24).toString("base64url");
    this.values.set(handle, value);
    return handle;
  }

  private validPageSize(size: number): number {
    if (!Number.isInteger(size) || size < 1 || size > 128) throw new Error("page size must be 1..128");
    return size;
  }
}

function sameBinding(a: ContinuationBinding, b: ContinuationBinding): boolean {
  return a.taskDigest === b.taskDigest && a.projectId === b.projectId && a.area === b.area &&
    a.revision === b.revision && a.types.length === b.types.length &&
    a.types.every((type, index) => type === b.types[index]);
}
