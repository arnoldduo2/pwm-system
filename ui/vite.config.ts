import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `pnpm dev` talks to a running `brain ui`: BRAIN_UI_PORT is the port it printed.
const apiPort = process.env["BRAIN_UI_PORT"] ?? "0";
const apiTarget = `http://127.0.0.1:${apiPort}`;

const LOCAL_NAMES: readonly string[] = ["localhost", "127.0.0.1", "[::1]"];

/** True when `origin` is the dev page itself: a local name, on the port this dev server has. */
function isDevOrigin(origin: string, port: number | undefined): boolean {
  if (port === undefined || !URL.canParse(origin)) return false;
  const url = new URL(origin);
  return (
    origin === url.origin &&
    url.protocol === "http:" &&
    LOCAL_NAMES.includes(url.hostname) &&
    (url.port === "" ? "80" : url.port) === String(port)
  );
}

export default defineConfig({
  plugins: [react()],
  base: "/",
  build: {
    outDir: "../plugin/ui",
    emptyOutDir: true,
    // No inline scripts or styles: the server's Content-Security-Policy allows only files.
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
  },
  server: {
    proxy: {
      // The server checks Host and Origin. Host is always replaced by the server's own. Origin
      // is replaced only when the request names the dev page itself: any other page that
      // reaches this port is refused here, and never arrives with an Origin the server trusts.
      // A request with no Origin (the page's own GETs) is passed on as it is, which the server
      // accepts, unless the browser says another site made it.
      "/api": {
        target: apiTarget,
        changeOrigin: true,
        bypass(req, res) {
          const origin = req.headers.origin;
          const site = req.headers["sec-fetch-site"];
          const own =
            origin === undefined
              ? site === undefined || site === "same-origin" || site === "none"
              : isDevOrigin(origin, req.socket.localPort);
          if (own) {
            if (origin !== undefined) req.headers.origin = apiTarget;
            return undefined;
          }
          if (res === undefined) return false;
          res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
          res.end(JSON.stringify({ error: "bad-origin" }));
          // The reply is written: Vite stops here when a path is returned and the reply is over.
          return req.url ?? "/";
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
