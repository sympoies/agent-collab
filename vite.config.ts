import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

// Content Security Policies for the built documents (docs/design.md, section 6). Only the build
// gets them: the dev server injects inline scripts for hot reload. The main page reads the
// configurable API endpoint; the local folder document (local/index.html) reads no network.
const MAIN_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'self' https:";
const LOCAL_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'none'";

const mainDocument = fileURLToPath(new URL("./index.html", import.meta.url));
const localDocument = fileURLToPath(new URL("./local/index.html", import.meta.url));

const contentSecurityPolicy: Plugin = {
  name: "content-security-policy",
  apply: "build",
  transformIndexHtml: {
    order: "pre",
    handler: (_html, context) => [
      {
        tag: "meta",
        attrs: {
          "http-equiv": "Content-Security-Policy",
          content: context.filename === localDocument ? LOCAL_CSP : MAIN_CSP,
        },
        injectTo: "head-prepend",
      },
    ],
  },
};

export default defineConfig(({ command }) => ({
  // The deployment path applies to production output only; local dev stays at "/".
  base: command === "build" ? (process.env.VITE_BASE_PATH ?? "/") : "/",
  plugins: [react(), contentSecurityPolicy],
  build: {
    rolldownOptions: { input: { main: mainDocument, local: localDocument } },
  },
  server: { strictPort: true },
  clearScreen: false,
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
  },
}));
