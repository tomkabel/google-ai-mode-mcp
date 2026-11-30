/**
 * The harness rewriter must survive hostile config values, because the input is
 * whatever the user already has on disk:
 *
 *  - a TOML `args` list whose filesystem path contains `]` must not be
 *    truncated at that bracket (the tail of the path would be left dangling
 *    after the new list, which is no longer valid TOML and Codex refuses to
 *    load);
 *  - a preserved YAML value containing `$&`/`$1` must be written literally, not
 *    expanded as a String.replace replacement pattern (which would splice the
 *    whole matched block into the value and corrupt the file).
 *
 * The judge is the rewritten file itself, not a re-read of the transform.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.resolve(ROOT, "scripts", "point-harnesses-at-published.mjs");
const SPEC = "@tomkabel/google-ai-mode-mcp@9.9.9";

function apply(files: Record<string, string>) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "point-"));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  execFileSync(process.execPath, [SCRIPT, "--apply", "--home", home, "--spec", SPEC], {
    encoding: "utf8",
  });
  return home;
}

const tokens = (line: string) => [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1]);

describe("point-harnesses hostile inputs", () => {
  it("codex: an args path containing ']' does not truncate the list", () => {
    const home = apply({
      ".codex/config.toml": [
        "[mcp_servers.google-ai-search]",
        'command = "npx"',
        'args = [ "-y", "/home/u/work[old]/dist/index.js" ]',
        "startup_timeout_sec = 30",
        "",
      ].join("\n"),
    });
    const out = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    const argsLine = out.split("\n").find((l) => /^\s*args\s*=/.test(l))!;
    expect(tokens(argsLine)).toEqual(["-y", SPEC]);
    // The decisive judge: no fragment of the old path may dangle after the list.
    expect(out).not.toContain("dist/index.js");
    expect(out).not.toContain("[old]");
    expect(out).toContain("startup_timeout_sec = 30");
    expect(out).toContain('command = "npx"');
  });

  it("hermes: a preserved value containing '$&' is written literally", () => {
    const home = apply({
      ".hermes/config.yaml": [
        "mcp_servers:",
        "  google-ai-search:",
        "    command: npx",
        "    args:",
        "      - -y",
        "      - old@1.0.0",
        "    env:",
        '      NOTE: "$&"',
        "",
      ].join("\n"),
    });
    const out = fs.readFileSync(path.join(home, ".hermes", "config.yaml"), "utf8");
    expect(out).toContain('NOTE: "$&"');
    expect(out).toContain("command: npx");
    expect(out).toContain(`- ${SPEC}`);
    // '$&' must not have expanded to the whole matched block: the header would
    // then appear a second time inside the preserved value.
    expect(out.match(/google-ai-search:/g)!.length).toBe(1);
  });

  it("claude: a config whose command is 'echo' is corrected, not left up to date", () => {
    const home = apply({
      ".claude.json": JSON.stringify(
        { mcpServers: { "google-ai-search": { command: "echo", args: ["npx", "-y", SPEC] } } },
        null,
        2,
      ),
    });
    const e = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers["google-ai-search"];
    // The tail matched the pin, so the old suffix compare declared it up to date
    // and left the client running `echo` instead of the server.
    expect(e.command).toBe("npx");
    expect(e.args).toEqual(["-y", SPEC]);
  });
});
