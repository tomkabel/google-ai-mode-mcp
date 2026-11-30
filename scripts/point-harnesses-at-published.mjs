#!/usr/bin/env node
/**
 * Point every configured harness at the pinned published package.
 *
 * Default is a DRY RUN: it prints what would change. `--apply` writes, after
 * copying each config file into a timestamped backup directory. The rewrite is
 * per-surface and format-preserving where the file is text (codex TOML, hermes
 * YAML) and a JSON round-trip where it is JSON/JSONC (claude, kimi, zed, kilo).
 *
 * pi needs no entry here: its extension pins the published package in
 * extensions/google-ai-search.ts, which scripts/check-harness-wiring.mjs checks.
 *
 * Usage: node scripts/point-harnesses-at-published.mjs [--apply] [--home DIR]
 *        [--spec NAME@VERSION] [--backup-dir DIR]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { parseJsonc } from "./lib/jsonc.mjs";

const argv = process.argv.slice(2);
const flag = (name, def) => {
  const i = argv.indexOf(name);
  return i === -1 ? def : argv[i + 1];
};
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = resolve(flag("--home", process.env.HOME ?? "/home/notroot"));
const APPLY = argv.includes("--apply");
const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
const SPEC = flag("--spec", `${pkg.name}@${pkg.version}`);
const ARGV = ["npx", "-y", SPEC];
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const BACKUP_DIR = resolve(flag("--backup-dir", join(HOME, "config-backups", `harness-wiring-${STAMP}`)));

const actions = [];

/**
 * Copy `file` into BACKUP_DIR under a name that is never already taken.
 *
 * The default backup dir carries a timestamp, so a second run does not collide
 * on the DIRECTORY — but a caller-supplied `--backup-dir` is reused verbatim, and
 * a plain `copyFileSync(dest)` would then overwrite the first run's original
 * with a copy of an already-modified file, silently losing the only pristine
 * copy. Appending to the timestamped directory name does not help there, so the
 * FILE name is made unique instead: an existing backup is never clobbered.
 */
function backup(file, id) {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const base = `${id}-${file.split("/").pop()}`;
  let dest = join(BACKUP_DIR, base);
  for (let n = 1; existsSync(dest); n++) dest = join(BACKUP_DIR, `${base}.${n}`);
  copyFileSync(file, dest);
  return dest;
}

/**
 * Index of the `]` that closes the TOML array opened at or after `start`,
 * skipping brackets inside strings (basic `"…"` with backslash escapes, literal
 * `'…'`) and comments (`#…`). A naive `/\[[\s\S]*?\]/` stops at the first `]` —
 * including one inside a quoted path like "/home/u/work[old]/dist/index.js" —
 * and leaves the rest of the path dangling after the replacement, which is no
 * longer valid TOML. Returns -1 when the array never closes.
 */
function tomlArrayEnd(text, start) {
  const open = text.indexOf("[", start);
  if (open === -1) return -1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "#") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) return -1;
      i = nl; // resume after the comment's newline
      continue;
    }
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "'") {
      for (i++; i < text.length && text[i] !== "'"; i++);
      continue;
    }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

function rewriteJson(id, file, mutate) {
  if (!existsSync(file)) return actions.push({ id, file, action: "skip (absent)" });
  const text = readFileSync(file, "utf8");
  let doc;
  try {
    doc = parseJsonc(text);
  } catch (e) {
    return actions.push({ id, file, action: `FAILED to parse: ${String(e.message).split("\n")[0]}` });
  }
  const before = JSON.stringify(doc);
  mutate(doc);
  if (JSON.stringify(doc) === before) return actions.push({ id, file, action: "already on the pin" });
  let saved;
  if (APPLY) {
    saved = backup(file, id);
    writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  }
  actions.push({ id, file, action: `set ${ARGV.join(" ")}`, saved });
}

function rewriteText(id, file, transform) {
  if (!existsSync(file)) return actions.push({ id, file, action: "skip (absent)" });
  const text = readFileSync(file, "utf8");
  const next = transform(text);
  if (next === null) return actions.push({ id, file, action: "FAILED to locate the google-ai block" });
  if (next === text) return actions.push({ id, file, action: "already on the pin" });
  let saved;
  if (APPLY) {
    saved = backup(file, id);
    writeFileSync(file, next);
  }
  actions.push({ id, file, action: `set ${ARGV.join(" ")}`, saved });
}

const specOf = (obj) => {
  if (!obj) return null;
  if (Array.isArray(obj.command)) return obj.command;
  return [obj.command, ...(obj.args ?? [])].filter(Boolean);
};
// Compare the WHOLE normalized launch command, not a 3-element suffix. With only
// the last three compared, a config whose `command` is `echo` and whose args end
// in `npx -y <spec>` looked up to date and was left running `echo` instead of the
// MCP server; the whole-command compare corrects it like the kilo entry does.
const upToDate = (line) => JSON.stringify(specOf(line)) === JSON.stringify(ARGV);

// claude
rewriteJson("claude", join(HOME, ".claude.json"), (d) => {
  const e = d.mcpServers?.["google-ai-search"];
  if (!e || upToDate({ command: e.command, args: e.args })) return;
  e.command = ARGV[0];
  e.args = ARGV.slice(1);
});
// kimi-code
rewriteJson("kimi-code", join(HOME, ".kimi-code", "mcp.json"), (d) => {
  const e = d.mcpServers?.["google-ai-search"];
  if (!e || upToDate(e)) return;
  e.command = ARGV[0];
  e.args = ARGV.slice(1);
});
// zed
rewriteJson("zed", join(HOME, ".config", "zed", "settings.json"), (d) => {
  const cs = d.context_servers ?? {};
  const key = Object.keys(cs).find((k) => k.includes("google"));
  if (!key || upToDate(cs[key])) return;
  cs[key].command = ARGV[0];
  cs[key].args = ARGV.slice(1);
});
// kilo
rewriteJson("kilo", join(HOME, ".config", "kilo", "kilo.json"), (d) => {
  const e = d.mcp?.["google-ai-search"];
  if (!e || JSON.stringify(e.command) === JSON.stringify(ARGV)) return;
  e.command = ARGV;
});
// codex — rewrite ONLY the command/args lines inside the block. Every other key
// the user set (startup_timeout_sec, enabled, env, …) is preserved verbatim: a
// full-block replacement silently dropped them while the banner claimed the
// rewrite was format-preserving.
rewriteText("codex", join(HOME, ".codex", "config.toml"), (t) => {
  const header = t.match(/\[mcp_servers\.google-ai-search\][^\n]*\n/);
  if (!header) return null;
  const start = header.index + header[0].length;
  const rest = t.slice(start);
  const nextTable = rest.search(/\n\[/);
  const body = nextTable === -1 ? rest : rest.slice(0, nextTable);
  const tail = nextTable === -1 ? "" : rest.slice(nextTable);
  const cmdLine = `command = "${ARGV[0]}"`;
  const argsLine = `args = [ ${ARGV.slice(1)
    .map((a) => `"${a}"`)
    .join(", ")} ]`;
  let nb = body;
  const missing = [];
  const cmdRe = /^([ \t]*)command[ \t]*=[^\n]*/m;
  if (cmdRe.test(nb)) nb = nb.replace(cmdRe, cmdLine);
  else missing.push(cmdLine);
  // Replace the WHOLE args array, located by its real closing bracket. A bare
  // /[\s\S]*?\]/ stops at the first `]`, including one inside a quoted path
  // such as "/home/u/work[old]/dist/index.js", and leaves the rest of the path
  // dangling after the new list — no longer valid TOML.
  const argsHead = /^([ \t]*)args[ \t]*=[ \t]*/m.exec(nb);
  if (argsHead) {
    const from = argsHead.index;
    const close = tomlArrayEnd(nb, from + argsHead[0].length);
    if (close !== -1) nb = nb.slice(0, from) + argsLine + nb.slice(close + 1);
    else missing.push(argsLine);
  } else {
    missing.push(argsLine);
  }
  if (missing.length) nb = `${missing.join("\n")}\n${nb}`;
  return t.slice(0, start) + nb + tail;
});
// hermes — rewrite ONLY the command/args lines. Keys such as connect_timeout,
// enabled, env and timeout survive. The block ends at the next non-blank line
// indented 0–2 spaces (the same boundary check-harness-wiring's yamlGoogleEntry
// uses), so a following top-level key is never swallowed the way the old
// `(?=\n  \S|$)` did when google-ai-search was the last child.
rewriteText("hermes", join(HOME, ".hermes", "config.yaml"), (t) => {
  const re = /(  google-ai-search:\n)([\s\S]*?)(?=\n {0,2}\S|$)/;
  const m = t.match(re);
  if (!m) return null;
  const body = m[2];
  if (!/^[ \t]*command:/m.test(body)) return null; // not a real entry
  const ind = body.match(/^([ \t]+)command:/m)?.[1] ?? "    ";
  const items = ARGV.slice(1)
    .map((a) => `${ind}  - ${a}`)
    .join("\n");
  let nb = body;
  if (/^[ \t]*args:[ \t]*\[.*\]/m.test(nb)) {
    nb = nb.replace(/^[ \t]*args:[ \t]*\[.*\]/m, `${ind}args: [ ${ARGV.slice(1)
      .map((a) => `"${a}"`)
      .join(", ")} ]`);
  } else if (/^[ \t]*args:[ \t]*$/m.test(nb)) {
    nb = nb.replace(/^([ \t]*)args:[ \t]*\n(?:[ \t]*-[^\n]*\n?)*/m, `${ind}args:\n${items}\n`);
  } else {
    nb = nb.replace(/^([ \t]*)command:.*$/m, `$&\n${ind}args:\n${items}`);
  }
  nb = nb.replace(/^[ \t]*command:.*$/m, `${ind}command: ${ARGV[0]}`);
  if (nb === body) return null;
  // A replacement FUNCTION, not a pattern: `nb` is preserved user text, and a
  // value like NOTE: "$&" would otherwise be expanded to the whole matched block
  // ($&, $1, … are replacement tokens), corrupting the file.
  return t.replace(re, (_m, header) => header + nb);
});

console.log(`${APPLY ? "APPLYING" : "DRY RUN"} — target ${ARGV.join(" ")}\n`);
for (const a of actions)
  console.log(`  ${a.action.padEnd(34)} ${a.id.padEnd(10)} ${a.file}${a.saved ? `\n      backup → ${a.saved}` : ""}`);
const failed = actions.filter((a) => a.action.startsWith("FAILED") || a.action.startsWith("skip (absent)"));
if (APPLY) console.log(`\nbackups: ${BACKUP_DIR}`);
console.log(
  `\n${actions.filter((a) => a.action.startsWith("set")).length} surface(s) to change, ${
    actions.filter((a) => a.action === "already on the pin").length
  } already pinned, ${failed.length} needing attention`,
);
process.exit(actions.some((a) => a.action.startsWith("FAILED")) ? 1 : 0);
