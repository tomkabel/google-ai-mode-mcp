/**
 * Log-level invariance of V2's registry classification.
 *
 * V2 (`scripts/check-publish-posture.mjs`) used to decide "unpublished version"
 * vs "registry unreadable" by matching npm's error TEXT. Under
 * `npm_config_loglevel=silent` npm's stderr is empty, so the same registry state
 * reported P14_registry_unreadable instead of SKIPPED_registry_unpublished — one
 * state, two verdicts. The decision now reads the registry's version LIST (data),
 * and this asserts the verdict survives the log level either way.
 *
 * The registry answer is INJECTED with `--registry-versions`, so the branch is
 * exercised deterministically regardless of what the live registry holds (before
 * the fix this test also could not prove anything once 1.1.0 was published).
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const SCRIPT = resolve(ROOT, "scripts", "check-publish-posture.mjs");
const SILENT = { ...process.env, npm_config_loglevel: "silent" };

function run(env: NodeJS.ProcessEnv, registryVersions: string) {
  const args = [SCRIPT, "--root", ROOT, "--visibility", "public", "--registry-versions", registryVersions];
  try {
    return { out: execFileSync(process.execPath, args, { encoding: "utf8", env }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
}

describe("publish-posture registry classification is log-level invariant", () => {
  it("an unpublished version is SKIPPED (exit 0), not P14, under either log level", () => {
    const loud = run(process.env, "[]");
    const quiet = run(SILENT, "[]");
    for (const [label, r] of [
      ["loud", loud],
      ["quiet", quiet],
    ] as const) {
      expect(r.out, label).toContain("SKIPPED_registry_unpublished");
      expect(r.out, label).not.toContain("P14_registry_unreadable");
      expect(r.code, label).toBe(0);
    }
  });

  it("a real registry read error still fails (exit 1) under either log level", () => {
    const injected = JSON.stringify({ error: "npm error code EAI_AGAIN\ngetaddrinfo ENOTFOUND registry.npmjs.org" });
    const loud = run(process.env, injected);
    const quiet = run(SILENT, injected);
    for (const [label, r] of [
      ["loud", loud],
      ["quiet", quiet],
    ] as const) {
      expect(r.out, label).toContain("P14_registry_unreadable");
      expect(r.out, label).not.toContain("SKIPPED_registry_unpublished");
      expect(r.code, label).toBe(1);
    }
  });
});
