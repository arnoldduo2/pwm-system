import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { createAuth } from "../src/ui/auth.js";

function request(headers: Record<string, string>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

describe("ui auth", () => {
  it("a code is exchanged once", () => {
    const auth = createAuth();
    const code = auth.newCode();
    const secret = auth.exchange(code);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(auth.exchange(code)).toBeNull();
  });

  it("a code expires after 120 seconds", () => {
    let at = Date.parse("2026-12-20T10:00:00Z");
    const auth = createAuth(() => new Date(at));
    const fresh = auth.newCode();
    const stale = auth.newCode();
    at += 119_000;
    expect(auth.exchange(fresh)).not.toBeNull();
    at += 2_000;
    expect(auth.exchange(stale)).toBeNull();
  });

  it("an unknown code gives nothing", () => {
    expect(createAuth().exchange("nope")).toBeNull();
  });

  it("refuses a foreign Host, a foreign Origin and a missing secret", () => {
    const auth = createAuth();
    const secret = auth.exchange(auth.newCode()) ?? "";
    const ok = { host: "127.0.0.1:5000", "x-brain-ui": secret };
    expect(auth.check(request({ ...ok, host: "evil.test:5000" }), 5000)).toBe("bad-host");
    expect(auth.check(request({ ...ok, host: "127.0.0.1:5001" }), 5000)).toBe("bad-host");
    expect(auth.check(request({ ...ok, origin: "http://evil.test" }), 5000)).toBe("bad-origin");
    expect(auth.check(request({ ...ok, origin: "null" }), 5000)).toBe("bad-origin");
    expect(auth.check(request({ host: "127.0.0.1:5000" }), 5000)).toBe("no-secret");
    expect(auth.check(request({ ...ok, "x-brain-ui": "wrong" }), 5000)).toBe("no-secret");
    expect(auth.check(request(ok), 5000)).toBe("ok");
    expect(
      auth.check(
        request({ host: "localhost:5000", origin: "http://localhost:5000", "x-brain-ui": secret }),
        5000,
      ),
    ).toBe("ok");
  });

  it("each auth has its own secret", () => {
    const one = createAuth();
    const two = createAuth();
    expect(one.exchange(one.newCode())).not.toBe(two.exchange(two.newCode()));
  });
});
