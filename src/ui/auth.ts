import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";

export const SECRET_HEADER = "x-brain-ui";
const CODE_LIFETIME_MS = 120_000;

export type CheckResult = "ok" | "bad-host" | "bad-origin" | "no-secret";

export interface Auth {
  /** A one-time code, valid for 120 seconds. Asked for by the owner, at the terminal. */
  newCode(): string;
  /**
   * A session secret of its own for a valid, unused code; null otherwise. A successful exchange
   * cancels every other code that is still out: a second connection needs a code the owner asked
   * for after this one.
   */
  exchange(code: string): string | null;
  /** How many unused, unexpired codes are out. */
  pending(): number;
  /** Every secret and every code stops working; the owner's way to cut a connection off. */
  revokeAll(): void;
  check(req: IncomingMessage, port: number): CheckResult;
}

function token(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function same(a: string, b: string): boolean {
  const left = crypto.createHash("sha256").update(a).digest();
  const right = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

/** The secret and the codes live in memory only: nothing is written anywhere. */
export function createAuth(now: () => Date = () => new Date()): Auth {
  // One secret for each exchange; all stay valid until `revokeAll` or the end of the run.
  const secrets = new Set<string>();
  const codes = new Map<string, number>();
  return {
    newCode() {
      const at = now().getTime();
      for (const [code, issued] of codes) if (at - issued > CODE_LIFETIME_MS) codes.delete(code);
      const code = token();
      codes.set(code, at);
      return code;
    },
    exchange(code) {
      let match: string | null = null;
      for (const known of codes.keys()) if (same(known, code)) match = known;
      if (match === null) return null;
      const issued = codes.get(match) ?? 0;
      codes.delete(match);
      if (now().getTime() - issued > CODE_LIFETIME_MS) return null;
      codes.clear();
      const secret = token();
      secrets.add(secret);
      return secret;
    },
    pending() {
      const at = now().getTime();
      let n = 0;
      for (const issued of codes.values()) if (at - issued <= CODE_LIFETIME_MS) n += 1;
      return n;
    },
    revokeAll() {
      secrets.clear();
      codes.clear();
    },
    check(req, port) {
      const hosts = [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`];
      if (!hosts.includes((req.headers.host ?? "").toLowerCase())) return "bad-host";
      const origin = req.headers.origin;
      if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) {
        return "bad-origin";
      }
      const given = req.headers[SECRET_HEADER];
      if (typeof given !== "string" || given === "") return "no-secret";
      let known = false;
      for (const secret of secrets) if (same(given, secret)) known = true;
      return known ? "ok" : "no-secret";
    },
  };
}
