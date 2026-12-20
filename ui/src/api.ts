/**
 * The page's only door to the server. The secret lives in this module's variable: not in
 * storage, a cookie or the address. The one-time code arrives in the address as `#code=...`,
 * is traded once for the secret, and is removed from the address.
 */

/** A failed call. `code` is the server's error name (`no-secret`, `store-changed`, ...). */
export class ApiError extends Error {
  readonly code: string;
  /** What the server said with a `refused` answer: why the change was declined. */
  readonly note: string | null;
  constructor(code: string, note: string | null = null) {
    super(code);
    this.name = "ApiError";
    this.code = code;
    this.note = note;
  }
}

let secret: string | null = null;
let connecting: Promise<void> | null = null;

/** Forgets the secret and any exchange in flight. For tests. */
export function resetForTests(): void {
  secret = null;
  connecting = null;
}

function takeCode(): string | null {
  const code = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("code");
  if (code !== null) {
    // The code is spent either way: it must not stay in the address bar or the history.
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  return code === null || code === "" ? null : code;
}

async function failure(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: unknown; note?: unknown };
    if (typeof body.error === "string") {
      return new ApiError(body.error, typeof body.note === "string" ? body.note : null);
    }
  } catch {
    // not JSON
  }
  return new ApiError("internal");
}

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch {
    throw new ApiError("unreachable");
  }
}

async function exchange(): Promise<void> {
  const code = takeCode();
  if (code === null) throw new ApiError("no-secret");
  const res = await send("/api/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) throw await failure(res);
  const body = (await res.json()) as { secret?: unknown };
  if (typeof body.secret !== "string") throw new ApiError("internal");
  secret = body.secret;
}

/**
 * Trades the link's one-time code for the secret. Safe to call twice (a second call shares the
 * first): the code works once. With no code in the address and no secret yet it throws
 * `ApiError("no-secret")`.
 */
export function connect(): Promise<void> {
  if (secret !== null) return Promise.resolve();
  connecting ??= exchange();
  return connecting;
}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  if (secret === null) throw new ApiError("no-secret");
  const headers = new Headers(init.headers);
  headers.set("x-brain-ui", secret);
  const res = await send(path, { ...init, headers });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as T;
}

export function get<T>(path: string): Promise<T> {
  return call<T>(path, { method: "GET" });
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return call<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
