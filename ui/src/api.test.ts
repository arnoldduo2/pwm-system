import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, connect, get, post, resetForTests } from "./api";

const SECRET = "s3cr3t-value-for-the-test";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  resetForTests();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  window.history.replaceState(null, "", "/#code=one-time-code");
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function lastCall(): { url: string; init: RequestInit } {
  const call = fetchMock.mock.calls.at(-1);
  if (call === undefined) throw new Error("fetch was not called");
  return { url: typeof call[0] === "string" ? call[0] : "", init: call[1] ?? {} };
}

function bodyOf(init: RequestInit): unknown {
  return typeof init.body === "string" ? JSON.parse(init.body) : undefined;
}

function dump(store: Storage): string {
  const out: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i) ?? "";
    out.push(key, store.getItem(key) ?? "");
  }
  return out.join("\n");
}

describe("api client", () => {
  it("exchanges the code, then removes it from the address", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await connect();
    const { url, init } = lastCall();
    expect(url).toBe("/api/exchange");
    expect(init.method).toBe("POST");
    expect(bodyOf(init)).toEqual({ code: "one-time-code" });
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("one-time-code");
  });

  it("sends the secret in X-Brain-UI on every call", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await connect();
    fetchMock.mockResolvedValueOnce(json(200, { projects: 1 }));
    await expect(get<{ projects: number }>("/api/status")).resolves.toEqual({ projects: 1 });
    const read = lastCall();
    expect(read.url).toBe("/api/status");
    expect(new Headers(read.init.headers).get("x-brain-ui")).toBe(SECRET);

    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await post("/api/entries/e1/reveal", { why: "x" });
    const write = lastCall();
    expect(write.init.method).toBe("POST");
    expect(new Headers(write.init.headers).get("x-brain-ui")).toBe(SECRET);
    expect(bodyOf(write.init)).toEqual({ why: "x" });
  });

  it("turns an error reply into an ApiError with the server's code", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await connect();
    fetchMock.mockResolvedValueOnce(json(409, { error: "store-changed" }));
    const err = await get("/api/status").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("store-changed");
    fetchMock.mockResolvedValueOnce(json(503, { error: "store-busy" }));
    await expect(get("/api/status")).rejects.toMatchObject({ code: "store-busy" });
    fetchMock.mockResolvedValueOnce(new Response("oops", { status: 500 }));
    await expect(get("/api/status")).rejects.toMatchObject({ code: "internal" });
  });

  it("says no-secret for any call once the terminal has revoked the link", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await connect();
    fetchMock.mockResolvedValue(json(401, { error: "no-secret" }));
    await expect(get("/api/changes/preview?action=undo&target=7")).rejects.toMatchObject({
      code: "no-secret",
    });
    fetchMock.mockResolvedValue(json(401, { error: "no-secret" }));
    await expect(post("/api/changes", { action: "undo", target: "7" })).rejects.toMatchObject({
      code: "no-secret",
    });
  });

  it("keeps the secret out of storage, cookies and the address", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await connect();
    const everything = [
      dump(window.localStorage),
      dump(window.sessionStorage),
      document.cookie,
      window.location.href,
    ].join("\n");
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain("one-time-code");
  });

  it("throws no-secret with no code and no secret, without calling the server", async () => {
    window.history.replaceState(null, "", "/");
    await expect(connect()).rejects.toMatchObject({ code: "no-secret" });
    await expect(get("/api/status")).rejects.toMatchObject({ code: "no-secret" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws no-secret when the code is refused, and still clears the address", async () => {
    fetchMock.mockResolvedValueOnce(json(401, { error: "no-secret" }));
    await expect(connect()).rejects.toMatchObject({ code: "no-secret" });
    expect(window.location.hash).toBe("");
  });

  it("exchanges once when connect is called twice", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { secret: SECRET }));
    await Promise.all([connect(), connect()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
