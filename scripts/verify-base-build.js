import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

const base = "/agent-collab/";
execFileSync("pnpm", ["build"], {
  stdio: "inherit",
  env: { ...process.env, VITE_BASE_PATH: base },
});

// Each built HTML document carries its own policy (docs/design.md, section 6). The main page
// reads the configurable API endpoint; the local document reads no network at all.
const MAIN_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'self' https:";
const LOCAL_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; " +
  "img-src 'self' blob:; connect-src 'none'";
const pages = [
  { file: "dist/index.html", csp: MAIN_CSP },
  { file: "dist/local/index.html", csp: LOCAL_CSP },
];

for (const { file, csp } of pages) {
  assert.ok(existsSync(file), `${file} should be part of the build`);
  const html = readFileSync(file, "utf8");

  const assetUrls = [...html.matchAll(/(?:src|href)="([^\x22\s]+\/assets\/[^\x22\s]+)"/g)].map(
    ([, url]) => url,
  );
  assert.ok(assetUrls.length > 0, `${file} should reference built assets`);
  assert.ok(
    assetUrls.every((url) => url.startsWith(`${base}assets/`)),
    `${file} asset URLs should start with ${base}: ${assetUrls.join(", ")}`,
  );

  const metaTags = html.match(/<meta http-equiv="Content-Security-Policy"[^>]*>/g) ?? [];
  assert.equal(metaTags.length, 1, `${file} should carry exactly one CSP meta tag`);
  const [metaTag] = metaTags;
  const content = /content="([^"]*)"/.exec(metaTag ?? "")?.[1]?.replaceAll("&#39;", "'");
  assert.equal(content, csp, `${file} should carry its exact CSP`);

  // The policy is in place before any script, stylesheet or preload is parsed.
  const firstResource = html.search(/<(script|link|style)\b/);
  assert.ok(
    firstResource === -1 || html.indexOf(metaTag ?? "") < firstResource,
    `${file} should declare its CSP before any script, link or style`,
  );
  assert.doesNotMatch(
    html,
    /<script(?![^>]*\bsrc=)[^>]*>/,
    `${file} should carry no inline script, which the policy blocks`,
  );
}

const html = readFileSync("dist/index.html", "utf8");
assert.match(
  html,
  new RegExp(`<link rel="icon" type="image/svg\\+xml" href="${base}favicon\\.svg"`),
  "the page should link its favicon under the base path",
);
assert.ok(existsSync("dist/favicon.svg"), "the favicon should be copied into the build");
