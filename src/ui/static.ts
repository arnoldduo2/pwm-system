import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

/** The only page rules: scripts and styles from this server alone, no framing, no base tag. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
} as const;

function reply(res: http.ServerResponse, status: number, type: string, body: Buffer | string) {
  const data = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(status, { ...HEADERS, "content-type": type, "content-length": data.length });
  res.end(data);
}

/** The real path of a file under `root`, or null when it is missing or lies outside. */
function inside(root: string, relative: string): string | null {
  const wanted = path.resolve(root, relative);
  if (wanted !== root && !wanted.startsWith(root + path.sep)) return null;
  try {
    const real = fs.realpathSync(wanted);
    if (real !== root && !real.startsWith(root + path.sep)) return null;
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Serves the built page from `staticDir`, only files inside it. A path with no file extension
 * that matches nothing gets index.html, so a page address typed in works; a missing asset is a
 * 404. Returns false when the request is not one this serves (not a GET or HEAD).
 */
export function serveStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  staticDir: string,
): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  // The folder itself may sit behind a link; files are compared against its real location.
  let root: string;
  try {
    root = fs.realpathSync(path.resolve(staticDir));
  } catch {
    root = "";
  }
  const send = (status: number, type: string, body: Buffer | string): boolean => {
    if (req.method === "HEAD") {
      res.writeHead(status, { ...HEADERS, "content-type": type });
      res.end();
    } else {
      reply(res, status, type, body);
    }
    return true;
  };

  const index = root === "" ? null : inside(root, "index.html");
  if (index === null) {
    return send(503, TYPES[".txt"] ?? "", 'The page files are missing. Run "pnpm build:ui".');
  }

  let relative: string;
  try {
    relative = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
  } catch {
    return send(404, TYPES[".txt"] ?? "", "Not found");
  }
  if (relative.includes("\0")) return send(404, TYPES[".txt"] ?? "", "Not found");
  relative = relative.replace(/^[/\\]+/, "");

  const found = relative === "" ? null : inside(root, relative);
  const file = found ?? (path.extname(relative) === "" ? index : null);
  if (file === null) return send(404, TYPES[".txt"] ?? "", "Not found");
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  return send(200, type, fs.readFileSync(file));
}
