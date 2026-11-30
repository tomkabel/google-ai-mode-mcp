/**
 * Deterministic sibling of tests/orphan-shutdown.test.ts.
 *
 * That file is frozen (byte-identical, per the operator's "never edit that test
 * file") and its red is racy: the pre-fix defect only fires when the async EPIPE
 * from a dead log reader wins the race against the shutdown path, which under
 * low load it does not (measured: 3 reds in 15 runs at the pre-fix commit).
 *
 * This gate injects that race (tests/support/async-stderr.mjs) so it is
 * repeatable, and asserts the invariant the shutdown fix establishes:
 *
 *   With the host's log reader gone, the server must not die abnormally and
 *   must still exit 0 promptly.
 *
 * measured, 3 runs each: pre-fix 5dc07f7 -> exit 1 via uncaughtException 3/3
 * (its uncaughtException handler logs to a dead stderr and aborts the process);
 * HEAD -> exit 0 3/3. The frozen test's predicate is "exits within 5s while
 * burning CPU ticks"; this one is "exits cleanly on a dead stderr, always".
 *
 * Non-vacuity: the injector records to DEAD_STDERR_PROBE whenever a deferred
 * stderr write actually runs, and this gate refuses to accept exit 0 unless at
 * least one such write happened — otherwise the EPIPE the gate exists for was
 * never delivered and a green run would prove nothing. Cleanup is registered
 * right after spawn so EVERY exit path (including a failed initialize) releases
 * the child and its pipes.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");
const INJECTOR = resolve(__dirname, "support", "async-stderr.mjs");
const EXIT_DEADLINE_MS = 2_000;

describe.runIf(process.platform === "linux")("dead-stderr shutdown (deterministic)", () => {
  it("exits 0 and does not raise an uncaughtException when the log reader is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dead-stderr-"));
    const probe = join(dir, "stderr-writes");
    const child = spawn(
      process.execPath,
      ["--import", INJECTOR, "--import", "tsx", "src/index.ts"],
      { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, DEAD_STDERR_PROBE: probe } },
    );

    let stderr = "";
    child.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    const exited = new Promise<string>((ok) =>
      child.on("exit", (code, signal) => ok(`${code ?? signal}`)),
    );

    // Registered immediately after spawn: if initialize never answers, the
    // assertion below throws BEFORE the normal stream teardown, so cleanup has to
    // release the child on that path too rather than leaving it running.
    const cleanup = async () => {
      try {
        child.stderr.destroy();
      } catch {
        /* already gone */
      }
      try {
        child.stdin.destroy();
      } catch {
        /* already gone */
      }
      child.kill("SIGKILL");
      await exited;
      rmSync(dir, { recursive: true, force: true });
    };

    try {
      // Prove the server is actually up before removing its log reader.
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "dead-stderr-gate", version: "1" },
          },
        })}\n`,
      );
      let stdout = "";
      const up = await new Promise<boolean>((ok) => {
        const t = setTimeout(() => ok(false), 15_000);
        child.stdout.on("data", (b: Buffer) => {
          stdout += b.toString();
          if (stdout.includes('"result"')) {
            clearTimeout(t);
            ok(true);
          }
        });
      });
      expect(up, "server never answered initialize").toBe(true);

      // The host vanished: its log reader is closed, then the shutdown path runs.
      child.stderr.destroy();
      child.stdin.destroy();
      const t0 = Date.now();
      child.kill("SIGTERM");

      const code = await Promise.race([
        exited,
        new Promise<"hung">((ok) => setTimeout(() => ok("hung"), EXIT_DEADLINE_MS)),
      ]);
      const ms = Date.now() - t0;

      // The deferred stderr write must have actually run: without this the pass
      // could come from process.exit(0) cancelling the queued write, so the EPIPE
      // the gate targets was never delivered.
      const writes = (() => {
        try {
          return readFileSync(probe, "utf8");
        } catch {
          return "";
        }
      })();
      expect(writes, "no deferred stderr write ever reported an error — the injected EPIPE never happened").toContain("error");

      if (code === "hung") {
        throw new Error(`did not exit within ${EXIT_DEADLINE_MS}ms of a dead log reader + SIGTERM`);
      }
      expect(stderr, `abnormal termination ${code} after ${ms}ms`).not.toContain("Uncaught exception");
      expect(code, `exit ${code} after ${ms}ms (stderr: ${stderr.slice(-300)})`).toBe("0");
    } finally {
      await cleanup();
    }
  });
});
