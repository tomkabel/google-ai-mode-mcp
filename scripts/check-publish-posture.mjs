#!/usr/bin/env node
/**
 * V2 — publish-posture verifier.
 *
 * A SECOND, independent verifier beside V1 (`scripts/check-harness-wiring.mjs`,
 * codes E00–E11). V1 is left byte-identical. V1 answers "is the published
 * tarball this tree's build?" by comparing registry and local pack shasums;
 * V2 answers what V1 was never asked:
 *
 *   - is the release pipeline configured to authenticate with OIDC only, with
 *     no long-lived token in reach?
 *   - does the repository STATE the provenance gap its own visibility forces,
 *     and state it with the LIVE visibility value?
 *
 * V1's blind spot, stated rather than implied: it recomputes the same quantity
 * on both sides and so cannot see a defective formula. V2 does not re-check
 * V1's arithmetic; it takes a reading V1 never takes.
 *
 * Codes
 *   P00_input_unreadable               package.json unparseable (judge input)
 *   P01_release_doc_missing            RELEASING.md absent
 *   P02_disclosure_missing             the provenance-disclosure line is gone
 *   P03_disclosure_visibility_stale    disclosed visibility != live visibility
 *   P04_workflow_missing               .github/workflows/publish.yml absent
 *   P05_workflow_malformed             file is not a workflow at all
 *   P06_oidc_permission_missing        no `id-token: write` for the OIDC exchange
 *   P07_action_unpinned                an action ref is not a 40-hex commit SHA
 *   P08_token_fallback_present         a long-lived token is reachable by the job
 *   P09_direct_publish_present         publishes directly instead of staging
 *   P10_environment_undeclared         job declares no human-approval environment
 *   P11_toolchain_unpinned             runner npm not pinned to the verified version
 *   P12_cache_enabled                  release build uses a dependency cache
 *   P13_attestation_absent             public repo, published version, no attestation
 *   P14_registry_unreadable            the registry could not be read (not the same as "absent")
 *   SKIPPED_attestations_repo_private  documented gap — see the RELEASING.md disclosure
 *   SKIPPED_registry_unpublished       version not on the registry yet
 *   SKIPPED_visibility_unprobed        no `gh` auth to read live visibility
 *
 * Usage
 *   node scripts/check-publish-posture.mjs [--root DIR] [--visibility private]
 *                                          [--registry-versions JSON]
 *                                          [--json] [--mutate]
 *
 * `--registry-versions JSON` injects the registry's version list (an array, or
 * `{ "error": "…" }` to simulate an unreadable registry), so the
 * SKIPPED_registry_unpublished / P14 branches and their log-level invariance can
 * be exercised deterministically without the live registry.
 *
 * Verdict: every record that is neither `PASS` nor a reported `SKIPPED_*` fails
 * the run. `--mutate` is the selftest: one structural mutation per check,
 * applied to a throwaway copy, asserting the expected code appears there and
 * does NOT appear on the clean copy.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const flag = (name, def) => {
  const i = argv.indexOf(name);
  return i === -1 ? def : argv[i + 1];
};

const ROOT = path.resolve(flag("--root", "."));
const VISIBILITY_OVERRIDE = flag("--visibility", null);
const REGISTRY_VERSIONS = flag("--registry-versions", null);
const JSON_OUT = argv.includes("--json");
const MUTATE = argv.includes("--mutate");

const WORKFLOW_REL = ".github/workflows/publish.yml";
const DOC_REL = "RELEASING.md";
const REPO = "tomkabel/google-ai-mode-mcp";
const EXPECTED_ENVIRONMENT = "npm-publish";
const DISCLOSURE_RE = /<!--\s*provenance-disclosure:\s*repository visibility is\s+(public|private)\b[^>]*-->/i;

const results = [];
const record = (surface, code, detail) => {
  results.push({ surface, code, detail });
  return code;
};
const pass = (surface, detail) => record(surface, "PASS", detail);

/** A judge's own input file is an input too: guard the read, never throw. */
function readRel(rel) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), "utf-8");
  } catch {
    return null;
  }
}

function liveVisibility() {
  if (VISIBILITY_OVERRIDE) {
    return { value: VISIBILITY_OVERRIDE.toLowerCase(), source: "--visibility override" };
  }
  try {
    const out = execFileSync("gh", ["repo", "view", REPO, "--json", "visibility", "--jq", ".visibility"], {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf-8",
    })
      .trim()
      .toLowerCase();
    return out ? { value: out, source: "gh repo view" } : { value: null, source: "gh repo view returned nothing" };
  } catch (e) {
    return { value: null, source: `gh repo view failed: ${String(e.message).split("\n")[0]}` };
  }
}

// ------------------------------------------------------- registry (data, not text)
/**
 * npm's failure text can LEAD with a warning line, so keep the whole (bounded)
 * text as the detail — but never CLASSIFY on it: it is empty under
 * `npm_config_loglevel=silent`, which used to turn "not published yet" into
 * P14_registry_unreadable.
 */
function npmErrText(e) {
  const text = String(e.stderr || e.message || "").replace(/\s+$/, "");
  return text.split("\n").filter((l) => l.trim()).slice(0, 6).join("; ") || "npm view failed";
}

/**
 * Published versions of a package, as DATA: an array, or `{ error }` when the
 * registry could not be read at all. `--registry-versions JSON` injects the
 * answer — an array (e.g. `[]`) or `{ "error": "…" }` — so the unpublished and
 * unreadable branches are exercised deterministically and the log-level
 * invariance is provable without depending on the live registry.
 */
function registryVersions(name) {
  if (REGISTRY_VERSIONS !== null) {
    try {
      const parsed = JSON.parse(REGISTRY_VERSIONS);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === "object" && "error" in parsed) return { error: String(parsed.error) };
      return [parsed];
    } catch (e) {
      return { error: `--registry-versions is not JSON: ${String(e.message).split("\n")[0]}` };
    }
  }
  try {
    const out = execFileSync("npm", ["view", name, "versions", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf-8",
      timeout: 30_000,
    });
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (e) {
    return { error: npmErrText(e) };
  }
}

/** Attestation presence for a published name@version: `{ present }` or `{ error }`. */
function attestationsOf(name, v) {
  try {
    const out = execFileSync("npm", ["view", `${name}@${v}`, "dist.attestations", "--json"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf-8",
      timeout: 30_000,
    }).trim();
    return { present: Boolean(out) && out !== "undefined" && out !== "{}" && out !== "null" };
  } catch (e) {
    return { error: npmErrText(e) };
  }
}

// ---------------------------------------------------------------- package.json
const pkgRaw = readRel("package.json");
let pkg = null;
if (pkgRaw === null) {
  record("package", "P00_input_unreadable", "package.json not found");
} else {
  try {
    pkg = JSON.parse(pkgRaw);
  } catch (e) {
    record("package", "P00_input_unreadable", `package.json is not JSON: ${String(e.message).split("\n")[0]}`);
  }
}
const pkgName = pkg?.name ?? "<unknown>";
const pkgVersion = pkg?.version ?? "<unknown>";

// ------------------------------------------------------------------- disclosure
const doc = readRel(DOC_REL);
if (doc === null) {
  record("disclosure", "P01_release_doc_missing", `${DOC_REL} not found`);
} else {
  const m = doc.match(DISCLOSURE_RE);
  if (!m) {
    record("disclosure", "P02_disclosure_missing", `no provenance-disclosure line in ${DOC_REL}`);
  } else {
    const declared = m[1].toLowerCase();
    pass("disclosure", `disclosure line present, declares visibility "${declared}"`);
    const live = liveVisibility();
    if (live.value === null) {
      record("disclosure", "SKIPPED_visibility_unprobed", `cannot read live visibility (${live.source})`);
    } else if (declared !== live.value) {
      record(
        "disclosure",
        "P03_disclosure_visibility_stale",
        `disclosure says "${declared}" but live visibility is "${live.value}" (${live.source}) — provenance availability changed; update ${DOC_REL}`,
      );
    } else {
      pass("disclosure", `declared visibility matches live value "${live.value}" (${live.source})`);
    }
  }
}

// --------------------------------------------------------------------- workflow
/**
 * Bodies of EVERY job that actually stages the release (contains `npm stage
 * publish`). The job-scoped checks (OIDC permission, environment, token
 * fallback, toolchain pin, cache) must bind to ALL of these jobs: a decoy job
 * that carries `id-token: write` and `environment: npm-publish` while the real
 * staging job goes without them must not turn those checks green — and returning
 * only the FIRST staging job let a SECOND one escape every job-scoped check,
 * since both carry the staging command so the direct-publish scan stays clean.
 */
function stagingJobs(code) {
  const lines = code.split("\n");
  const jobsIdx = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsIdx === -1) return [];
  const jobs = [];
  let cur = null;
  for (let i = jobsIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\S/.test(l)) break; // a new top-level key ends the jobs map
    const m = l.match(/^ {2}([A-Za-z0-9_.-]+):\s*$/);
    if (m) {
      cur = { name: m[1], body: [] };
      jobs.push(cur);
    } else if (cur) cur.body.push(l);
  }
  return jobs
    .filter((j) => /\bnpm\s+stage\s+publish\b/.test(j.body.join("\n")))
    .map((j) => ({ name: j.name, body: j.body.join("\n") }));
}

/**
 * Body of the WORKFLOW-level `env:` block (the top-level key before `jobs:`),
 * which GitHub applies to EVERY job's steps. A token declared here is inherited
 * by the staging job, so the token scan must read it: reading only the job body
 * let an `env: { NODE_AUTH_TOKEN }` header escape P08 while the job bodies stayed clean.
 */
function topLevelEnv(code) {
  const lines = code.split("\n");
  const i = lines.findIndex((l) => /^env:/.test(l));
  if (i === -1) return "";
  const body = [lines[i].replace(/^env:[ \t]*/, "")];
  for (let j = i + 1; j < lines.length; j++) {
    if (/^\S/.test(lines[j])) break; // next top-level key
    body.push(lines[j]);
  }
  return body.join("\n");
}

const wf = readRel(WORKFLOW_REL);
if (wf === null) {
  record("workflow", "P04_workflow_missing", `${WORKFLOW_REL} not found`);
} else if (wf.trim() === "" || !/^name:/m.test(wf) || !/^jobs:/m.test(wf)) {
  record("workflow", "P05_workflow_malformed", `${WORKFLOW_REL} is empty or has no top-level name:/jobs:`);
} else {
  pass("workflow", `${WORKFLOW_REL} present and structurally recognisable`);

  // Comment-only lines are stripped before the structural scans: a comment
  // explaining a rule must not be read as that rule being broken. Inline
  // comments are NOT stripped, so never put a bare direct-publish command or
  // a token name inside one.
  const wfCode = wf
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

  // Job-scoped checks read EVERY staging job's body, not the whole file.
  const staging = stagingJobs(wfCode);
  const jobs = staging.length ? staging : [{ name: "(workflow)", body: wfCode }];
  const many = staging.length > 1;
  const tag = (j) => (many ? `${j.name}: ` : "");

  // P06 — OIDC must be enabled on every staging job.
  const noOidc = jobs.filter((j) => !/^\s*id-token:\s*write\s*$/m.test(j.body));
  if (noOidc.length === 0) {
    pass(
      "workflow",
      many
        ? `OIDC enabled (id-token: write) on all ${jobs.length} staging jobs`
        : "OIDC enabled (id-token: write) on the staging job",
    );
  } else {
    record(
      "workflow",
      "P06_oidc_permission_missing",
      `no \`id-token: write\` on staging job(s) ${noOidc.map((j) => j.name).join(", ")} — the OIDC exchange cannot happen`,
    );
  }

  // `uses:` values contain no whitespace, so a trailing `# vX` version comment
  // is tolerated here (and does not hide an unpinned ref).
  const refs = [...wfCode.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((m) => m[1]);
  const unpinned = refs.filter((r) => !/@[0-9a-f]{40}$/.test(r));
  if (refs.length === 0) {
    record("workflow", "P07_action_unpinned", "no action refs found — the pin check cannot bind");
  } else if (unpinned.length) {
    record("workflow", "P07_action_unpinned", `not SHA-pinned: ${unpinned.join(", ")}`);
  } else {
    pass("workflow", `all ${refs.length} action refs pinned to commit SHAs`);
  }

  // P08 — a token is reachable if it sits in any staging job body OR in the
  // workflow-level env block, which the runner inherits into every step.
  const tokenScope = `${topLevelEnv(wfCode)}\n${jobs.map((j) => j.body).join("\n")}`;
  const tokenLines = tokenScope.split("\n").filter((l) => /NODE_AUTH_TOKEN|_authToken|secrets\.NPM/i.test(l));
  if (tokenLines.length) {
    record("workflow", "P08_token_fallback_present", `long-lived token reachable: ${tokenLines[0].trim()}`);
  } else {
    pass("workflow", "no long-lived npm token reachable by the publish job");
  }

  // P09 — scan the WHOLE workflow: a direct `npm publish` in a sibling job
  // bypasses the staging job's environment approval just as well as one inside it.
  const direct = wfCode.split("\n").filter((l) => /\bnpm\s+publish\b/.test(l) && !/\bnpm\s+stage\s+publish\b/.test(l));
  const staged = staging.length > 0;
  if (direct.length) {
    record("workflow", "P09_direct_publish_present", `direct publish reachable: ${direct[0].trim()}`);
  } else if (!staged) {
    record("workflow", "P09_direct_publish_present", "no `npm stage publish` — nothing stages a reviewable release");
  } else {
    pass("workflow", "publishes via `npm stage publish` (maintainer 2FA approval required)");
  }

  // P10 — every staging job must declare the named environment.
  const envProblems = jobs
    .map((j) => {
      const decl = j.body.match(/^\s*environment:\s*(\S+)\s*$/m);
      if (!decl) return `${tag(j)}no \`environment:\``;
      if (decl[1] !== EXPECTED_ENVIRONMENT) {
        return `${tag(j)}declares environment "${decl[1]}" but the runbook and the trusted-publisher binding name "${EXPECTED_ENVIRONMENT}"`;
      }
      return null;
    })
    .filter(Boolean);
  if (envProblems.length === 0) {
    pass("workflow", `declares environment "${EXPECTED_ENVIRONMENT}"`);
  } else {
    record("workflow", "P10_environment_undeclared", `${envProblems.join("; ")} — no human approval gate on the runner`);
  }

  // P11 — every staging job must pin npm.
  const pinProblems = jobs
    .map((j) => (/npm\s+install\s+-g\s+npm@\d+\.\d+\.\d+/.test(j.body) ? null : `${tag(j)}runner npm is not pinned`))
    .filter(Boolean);
  if (pinProblems.length === 0) {
    const pins = [...new Set(jobs.map((j) => j.body.match(/npm\s+install\s+-g\s+npm@(\d+\.\d+\.\d+)/)[1]))];
    pass("workflow", `runner npm pinned to ${pins.join(", ")} (must equal the version that produced the verified tarball)`);
  } else {
    record(
      "workflow",
      "P11_toolchain_unpinned",
      `${pinProblems.join("; ")} — a different npm major repacks the tarball and false-fails V1/E10`,
    );
  }

  // P12 — every staging job must disable the dependency cache.
  const cacheProblems = jobs
    .map((j) => (/package-manager-cache:\s*false\s*$/m.test(j.body) ? null : `${tag(j)}package-manager-cache is not false`))
    .filter(Boolean);
  if (cacheProblems.length === 0) {
    pass("workflow", "dependency cache disabled for the release build");
  } else {
    record("workflow", "P12_cache_enabled", cacheProblems.join("; "));
  }
}

// --------------------------------------------------- provenance (registry side)
const live = liveVisibility();
if (live.value === null) {
  record("provenance", "SKIPPED_visibility_unprobed", `cannot read live visibility (${live.source})`);
} else if (live.value === "private") {
  record(
    "provenance",
    "SKIPPED_attestations_repo_private",
    "repository is private, so npm generates no provenance attestation — the gap must be DISCLOSED in RELEASING.md (enforced by P02/P03)",
  );
} else {
  // Decide from the registry's DATA, not from npm's error text: ask for the
  // version LIST first. "Not published yet" is a registry ANSWER — the list lacks
  // the version — and survives a log-level change. Only a registry that cannot be
  // READ at all fails closed (P14). The old text match on `E404` produced P14
  // under `npm_config_loglevel=silent`, because stderr is empty there.
  const versions = registryVersions(pkgName);
  if (versions.error) {
    record("provenance", "P14_registry_unreadable", `${pkgName} versions could not be read: ${versions.error}`);
  } else if (!versions.includes(pkgVersion)) {
    record(
      "provenance",
      "SKIPPED_registry_unpublished",
      `${pkgName}@${pkgVersion} is not on the registry yet (registry holds ${versions.length}: ${versions.join(", ") || "none"})`,
    );
  } else {
    const att = attestationsOf(pkgName, pkgVersion);
    if (att.error) {
      record("provenance", "P14_registry_unreadable", `${pkgName}@${pkgVersion} attestations could not be read: ${att.error}`);
    } else if (att.present) {
      pass("provenance", `${pkgName}@${pkgVersion} carries a provenance attestation`);
    } else {
      record(
        "provenance",
        "P13_attestation_absent",
        `${pkgName}@${pkgVersion} is published with no attestation although the repository is public`,
      );
    }
  }
}

// ----------------------------------------------------------------------- verdict
const isFailure = (r) => r.code !== "PASS" && !r.code.startsWith("SKIPPED_");
const failures = results.filter(isFailure);

if (JSON_OUT) {
  process.stdout.write(JSON.stringify({ results, failures: failures.length, root: ROOT }, null, 2) + "\n");
} else {
  for (const r of results) console.log(`${r.code.padEnd(34)} ${r.surface.padEnd(11)} ${r.detail}`);
  const counts = [
    `${results.filter((r) => r.code === "PASS").length} pass`,
    `${results.filter((r) => r.code.startsWith("SKIPPED_")).length} skipped`,
    `${failures.length} failed`,
  ];
  console.log(`\n${counts.join(", ")}`);
}

// -------------------------------------------------------------------- --mutate
if (MUTATE) {
  const SELF = fileURLToPath(import.meta.url);
  const FILES = ["package.json", DOC_REL, WORKFLOW_REL];

  const makeTree = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "posture-"));
    for (const rel of FILES) {
      const src = path.join(ROOT, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
    return dir;
  };

  // The declared visibility is READ from the document, never hardcoded: the
  // harness must not assume which side of the flip the tree is on, or the clean
  // baseline goes red the moment the repository is made public (it did).
  let declared = "private";
  try {
    declared = (fs.readFileSync(path.join(ROOT, DOC_REL), "utf8").match(DISCLOSURE_RE) ?? [])[1]?.toLowerCase() ?? "private";
  } catch {
    /* no doc: P01/P02 already decide that, and the flip mutation reports itself */
  }

  // A red tree is a legitimate verdict, not a crash: read the codes from a
  // non-zero exit instead of letting the runner turn it into an exception.
  const runJudge = (dir) => {
    const r = spawnSync(process.execPath, [SELF, "--root", dir, "--visibility", declared, "--json"], {
      encoding: "utf-8",
    });
    if (!r.stdout) throw new Error(`judge produced no verdict (status ${r.status}): ${r.stderr}`);
    return new Set(JSON.parse(r.stdout).results.map((x) => x.code));
  };

  /** Mutate by STRUCTURE, and refuse to count a no-op as a catch. */
  const applyMutation = (dir, mut) => {
    const file = path.join(dir, mut.file === "doc" ? DOC_REL : WORKFLOW_REL);
    if (mut.kind === "remove") {
      if (!fs.existsSync(file)) throw new Error(`${path.basename(file)} already absent`);
      fs.rmSync(file);
      return;
    }
    if (mut.kind === "empty") {
      const before = fs.readFileSync(file, "utf-8");
      if (!before.trim()) throw new Error(`${path.basename(file)} already empty`);
      fs.writeFileSync(file, "");
      return;
    }
    const before = fs.readFileSync(file, "utf-8");
    // A mutation may be a single {pattern,repl} or a sequence of edits, so one
    // mutation can move a line between jobs (remove here, add there).
    const edits = mut.edits ?? [{ pattern: mut.pattern, repl: mut.repl }];
    let after = before;
    for (const edit of edits) {
      if (!edit.pattern.test(after)) throw new Error(`target not present in ${path.basename(file)}: ${edit.pattern}`);
      const next = after.replace(edit.pattern, edit.repl);
      if (next === after) throw new Error(`no-op mutation in ${path.basename(file)}: ${edit.pattern}`);
      after = next;
    }
    fs.writeFileSync(file, after);
  };

  const MUTATIONS = [
    { name: "release-doc-removed", expected: "P01_release_doc_missing", file: "doc", kind: "remove" },
    {
      name: "disclosure-line-deleted",
      expected: "P02_disclosure_missing",
      file: "doc",
      kind: "replace",
      pattern: /^<!--\s*provenance-disclosure:[^>]*-->\n?/m,
      repl: "",
    },
    {
      name: "disclosure-visibility-flipped",
      expected: "P03_disclosure_visibility_stale",
      file: "doc",
      kind: "replace",
      pattern: /(provenance-disclosure:\s*repository visibility is\s+)(public|private)/i,
      repl: (_m, prefix, word) => prefix + (word.toLowerCase() === "private" ? "public" : "private"),
    },
    { name: "workflow-removed", expected: "P04_workflow_missing", file: "wf", kind: "remove" },
    { name: "workflow-emptied", expected: "P05_workflow_malformed", file: "wf", kind: "empty" },
    {
      name: "oidc-permission-dropped",
      expected: "P06_oidc_permission_missing",
      file: "wf",
      kind: "replace",
      pattern: /^\s*id-token:\s*write\s*$/m,
      repl: "",
    },
    {
      name: "oidc-moved-to-decoy-job",
      expected: "P06_oidc_permission_missing",
      file: "wf",
      // A decoy job holding `id-token: write` must NOT satisfy the check while
      // the staging job goes without it: the check is bound to the staging job.
      edits: [
        { pattern: /^\s*id-token:\s*write\s*$\n/m, repl: "" },
        {
          pattern: /^jobs:\n/m,
          repl: "jobs:\n  decoy:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n    steps:\n      - run: echo decoy\n",
        },
      ],
    },
    {
      name: "environment-moved-to-decoy-job",
      expected: "P10_environment_undeclared",
      file: "wf",
      edits: [
        { pattern: /^\s*environment:\s*\S+\s*$\n/m, repl: "" },
        {
          pattern: /^jobs:\n/m,
          repl: "jobs:\n  decoy:\n    runs-on: ubuntu-latest\n    environment: npm-publish\n    steps:\n      - run: echo decoy\n",
        },
      ],
    },
    {
      name: "action-unpinned",
      expected: "P07_action_unpinned",
      file: "wf",
      kind: "replace",
      pattern: /@[0-9a-f]{40}/,
      repl: "@v6",
    },
    {
      name: "token-fallback-injected",
      expected: "P08_token_fallback_present",
      file: "wf",
      kind: "replace",
      pattern: /^(\s*)- name: Stage the release/m,
      repl: "$1- env:\n$1    NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n$1- name: Stage the release",
    },
    {
      name: "token-fallback-in-workflow-env",
      expected: "P08_token_fallback_present",
      file: "wf",
      // A token inherited from the WORKFLOW-level env block, with the job body
      // left clean: the check must read the top-level env, not only the job.
      kind: "replace",
      pattern: /^permissions: \{\}\n/m,
      repl: "permissions: {}\nenv:\n  NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}\n",
    },
    {
      name: "direct-publish",
      expected: "P09_direct_publish_present",
      file: "wf",
      kind: "replace",
      pattern: /npm stage publish/,
      repl: "npm publish",
    },
    {
      name: "direct-publish-in-sibling-job",
      expected: "P09_direct_publish_present",
      file: "wf",
      // A decoy job that publishes directly while the staging job stays intact:
      // the direct-publish scan must cover the whole workflow, not one job.
      kind: "replace",
      pattern: /^jobs:\n/m,
      repl: "jobs:\n  sneak:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish\n",
    },
    {
      name: "second-staging-job-unhardened",
      expected: "P06_oidc_permission_missing",
      file: "wf",
      // A SECOND staging job APPENDED after the valid one, carrying none of the
      // hardening. Both stage, so the direct-publish scan stays clean, and a
      // `find`-the-first scan reads only the valid job and misses it entirely.
      kind: "replace",
      pattern: /^        run: npm stage publish --tag latest --access public\n/m,
      repl: "        run: npm stage publish --tag latest --access public\n  shadow:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm stage publish\n",
    },
    {
      name: "environment-dropped",
      expected: "P10_environment_undeclared",
      file: "wf",
      kind: "replace",
      pattern: /^\s*environment:\s*\S+\s*$\n/m,
      repl: "",
    },
    {
      name: "toolchain-unpinned",
      expected: "P11_toolchain_unpinned",
      file: "wf",
      kind: "replace",
      pattern: /^\s*run:\s*npm install -g npm@\d+\.\d+\.\d+\s*$\n/m,
      repl: "",
    },
    {
      name: "cache-enabled",
      expected: "P12_cache_enabled",
      file: "wf",
      kind: "replace",
      pattern: /(package-manager-cache:\s*)false/,
      repl: "$1true",
    },
  ];

  const cleanCodes = runJudge(makeTree());
  console.log("\nmutation selftest");
  let caught = 0;
  let bad = 0;
  for (const mut of MUTATIONS) {
    const dir = makeTree();
    try {
      applyMutation(dir, mut);
    } catch (e) {
      console.log(`  VACUOUS   ${mut.name.padEnd(30)} mutation not applied: ${e.message}`);
      bad += 1;
      continue;
    }
    const codes = runJudge(dir);
    const observed = [...codes].filter((c) => !c.startsWith("SKIPPED_") && c !== "PASS").sort();
    if (cleanCodes.has(mut.expected)) {
      console.log(`  VACUOUS   ${mut.name.padEnd(30)} ${mut.expected} already fires on the clean tree`);
      bad += 1;
    } else if (codes.has(mut.expected)) {
      console.log(`  caught    ${mut.name.padEnd(30)} ${mut.expected}   observed: ${observed.join(", ")}`);
      caught += 1;
    } else {
      console.log(`  MISSED    ${mut.name.padEnd(30)} expected ${mut.expected}; observed: ${observed.join(", ") || "none"}`);
      bad += 1;
    }
  }
  console.log(`\n${caught}/${MUTATIONS.length} mutations caught, ${bad} vacuous or missed`);
  console.log("UNEXERCISED by mutation: P13_attestation_absent and P14_registry_unreadable need a registry answer");
  console.log("             about a PUBLISHED version. Their branches, and the log-level invariance of the");
  console.log("             skip-vs-fail decision, are covered by tests/publish-posture-registry.test.ts, which");
  console.log("             injects the registry answer with --registry-versions.");
  if (bad > 0) process.exit(2);
}

process.exit(failures.length ? 1 : 0);
