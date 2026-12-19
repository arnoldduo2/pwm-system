import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";

export const SECRET_HEADER = "x-brain-ui";
const CODE_LIFETIME_MS = 120_000;

export type CheckResult = "ok" | "bad-host" | "bad-origin" | "no-secret";

export interface Auth {
  /** A one-time code, valid for 120 seconds. */
  newCode(): string;
  /** The session secret for a valid, unused code; null otherwise. */
  exchange(code: string): string | null;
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
  const secret = token();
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
      return now().getTime() - issued > CODE_LIFETIME_MS ? null : secret;
    },
    check(req, port) {
      const hosts = [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`];
      if (!hosts.includes((req.headers.host ?? "").toLowerCase())) return "bad-host";
      const origin = req.headers.origin;
      if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`)) {
        return "bad-origin";
      }
      const given = req.headers[SECRET_HEADER];
      if (typeof given !== "string" || given === "" || !same(given, secret)) return "no-secret";
      return "ok";
    },
  };
}
