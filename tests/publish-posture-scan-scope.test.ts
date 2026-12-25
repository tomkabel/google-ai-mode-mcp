/**
 * V2's workflow scans must not be evadable by moving a construct out of the
 * staging job's body:
 *
 *  - a long-lived token in the WORKFLOW-level `env` block is inherited by the
 *    publishing job, so P08 must read the top-level env, not only the job body;
 *  - a direct `npm publish` in a SIBLING job bypasses the staging job's
 *    environment approval just as well as one inside it, so P09 must scan the
 *    whole workflow, not one job.
 *
 * The registry answer is injected (`--registry-versions '[]'`) so the run is
 * deterministic and needs no network; only the workflow scan is under test.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.resolve(ROOT, "scripts", "check-publish-posture.mjs");
const PKG = JSON.stringify({ name: "@tomkabel/google-ai-mode-mcp", version: "1.1.0" });
const DOC = "<!-- provenance-disclosure: repository visibility is public -->\n";

const BASE_WF = [
  "name: publish",
  "on:",
  "  push:",
  "    tags:",
  '      - "v*"',
  "permissions: {}",
  "jobs:",
  "  stage:",
  "    runs-on: ubuntu-latest",
  "    environment: npm-publish",
  "    permissions:",
  "      contents: read",
  "      id-token: write",
  "    steps:",
  "      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803",
  "      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38",
  "        with:",
  "          package-manager-cache: false",
  "      - run: npm install -g npm@12.2.3",
  "      - run: npm stage publish",
  "",
].join("\n");

function tree(wf: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-scope-"));
  fs.writeFileSync(path.join(dir, "package.json"), PKG);
  fs.writeFileSync(path.join(dir, "RELEASING.md"), DOC);
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".github", "workflows", "publish.yml"), wf);
  return dir;
}

function codes(dir: string) {
  let out = "";
  try {
    out = execFileSync(
      process.execPath,
      [SCRIPT, "--root", dir, "--visibility", "public", "--registry-versions", "[]", "--json"],
      { encoding: "utf8" },
    );
  } catch (e) {
    // A detected evasion is a FAILURE (exit 1), so the judge's stdout rides on
    // the thrown error — read the codes from there.
    out = (e as { stdout?: string }).stdout ?? "";
  }
  return new Set<string>(JSON.parse(out).results.map((r: { code: string }) => r.code));
}

describe("V2 workflow scan scope", () => {
  it("clean staging workflow: neither P08 nor P09 fires", () => {
    const c = codes(tree(BASE_WF));
    expect(c.has("P08_token_fallback_present")).toBe(false);
    expect(c.has("P09_direct_publish_present")).toBe(false);
  });

  it("a workflow-level env token is caught (P08) though the job body is clean", () => {
    const wf = BASE_WF.replace(
      "permissions: {}\n",
      "permissions: {}\nenv:\n  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n",
    );
    expect(codes(tree(wf)).has("P08_token_fallback_present")).toBe(true);
  });

  it("a direct publish in a sibling job is caught (P09)", () => {
    const wf = BASE_WF.replace(
      "jobs:\n",
      "jobs:\n  sneak:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish\n",
    );
    expect(codes(tree(wf)).has("P09_direct_publish_present")).toBe(true);
  });

  it("a second staging job appended after a valid one is caught (P06/P10/P11/P12)", () => {
    // The hardened job comes FIRST, so a scan that reads only the first staging
    // job sees nothing wrong; the appended job is the one that must be checked.
    const wf = BASE_WF.replace(
      "      - run: npm stage publish\n",
      "      - run: npm stage publish\n  shadow:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm stage publish\n",
    );
    const c = codes(tree(wf));
    for (const code of [
      "P06_oidc_permission_missing",
      "P10_environment_undeclared",
      "P11_toolchain_unpinned",
      "P12_cache_enabled",
    ]) {
      expect(c.has(code), code).toBe(true);
    }
  });
});
