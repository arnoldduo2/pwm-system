import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `pnpm dev` talks to a running `brain ui`: BRAIN_UI_PORT is the port it printed.
const apiPort = process.env["BRAIN_UI_PORT"] ?? "0";
const apiTarget = `http://127.0.0.1:${apiPort}`;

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
      // The server checks Host and Origin, so the dev page's own are replaced by the server's.
      "/api": { target: apiTarget, changeOrigin: true, headers: { origin: apiTarget } },
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
