# Releasing `@tomkabel/google-ai-mode-mcp`

Operator runbook for publishing this package. It is also the document **V2**
(`scripts/check-publish-posture.mjs`) audits: the disclosure line below is a
machine-checked contract, not prose.

## Provenance status — disclosure

<!-- provenance-disclosure: repository visibility is PUBLIC, so npm generates a provenance attestation for releases published through this workflow. -->

`docs.npmjs.com/trusted-publishers` states provenance is generated only when
**all** of these hold: publishing via trusted publishing, publishing from a
*public* repository, publishing a public package. The repository was made public
on 2026-11-21 (ADR 0003), which is the change that lifted the ceiling — before
it, npm generated no attestation regardless of how the pipeline was configured,
because provenance is `not supported for private repositories even when
publishing public packages`.

The guarantee is forward-looking, and this is the part that is easy to overstate:
**no artifact published so far carries an attestation.** The registry holds
`0.0.0-stage`, which predates this pipeline. The first attested artifact will be
the first version published through `publish.yml`.

V2 enforces the honesty of this paragraph rather than trusting it: it fails with
`P02_disclosure_missing` if the line above is removed, with
`P03_disclosure_visibility_stale` if the repository's live visibility stops
matching the word `PUBLIC` in it, and with `P13_attestation_absent` if a version
is published from a public repository while carrying no attestation. Making the
repository private again therefore forces this section to be rewritten instead of
quietly becoming false; attestations already issued stay valid, but no new ones
would be generated.

## Measured state (2026-11-30)

Already true, and verified rather than assumed:

- `@tomkabel/google-ai-mode-mcp` exists on the registry. Its only published
  version is the staged-publishing placeholder `0.0.0-stage`, which is what
  `latest` currently resolves to.
- `1.1.1` is **staged** and awaiting a maintainer 2FA approval — stage id
  `67a5e5c4-07f4-4981-b950-8c0df0b6aec0`, shasum
  `7dd0d2e6fbdd86a3d07797b4ed0c044a35e9d995`, dist-tag `latest`.
- That shasum equals `npm pack` of this tree (npm 12.2.3, the pinned toolchain),
  so "the staged artifact is this code" is a checked fact.
- A **stale `1.1.0` stage** (id `676389b9-3b13-4f8f-8562-f38438b2100e`, shasum
  `4d4dbda851c6adb69823dd75151b4cfe701d79f3`, 2026-11-21) is still present. Its
  tarball predates this tree, and npm's one-version-one-slot rule blocks
  re-staging `1.1.0` (`E409 Cannot stage previously published version`). Removing
  it needs `npm stage reject` (interactive 2FA) and is not on the critical path,
  because the first release goes out as `1.1.1`.
- GitHub Actions schedules jobs in this repository: probe run `44847913983`
  picked up a runner 3 s after the push and completed `success`.
- `README.md` advertises `@tomkabel/google-ai-mode-mcp@1.1.1`, which currently
  returns `E404` because that version is staged and not yet approved.
- That makes the pi extension **unable to start**. `npm run check:harness:spawn`
  reports `E09_spawn_failed: npx -y @tomkabel/google-ai-mode-mcp@1.1.1: exited
  127 before handshake`, while the other six surfaces run this repo's `dist/`
  and complete a real `tools/list` with `search_ai` listed. So "not published
  yet" is a SKIP for V1's artifact comparison but a genuine runtime outage for
  the one surface that spawns the published package. Approving the staged
  `1.1.1` is what closes it; nothing in this repository can.
- The repository is **public** as of 2026-11-21 (ADR 0003) — the change that
  makes provenance possible at all. Secret scanning, push protection and
  Dependabot security updates are enabled. `secret_scanning_validity_checks` and
  `secret_scanning_non_provider_patterns` remain `disabled`: the settings API
  accepts the request and does not apply it, so treat them as unavailable on this
  account rather than as configured.

Not yet done: the npm trusted-publisher connection does not exist. Nothing on
npmjs.com has been changed.

## Order of operations

The two hard constraints make the order non-negotiable:

- the workflow filename and the environment name in the connection are
  **immutable** once created — changing either means deleting the connection and
  making a new one;
- a new connection **expires after 2 days** if it does not complete a first
  successful publish, and an expired connection cannot be edited.

1. **Merge this branch to `main`.** `.github/workflows/publish.yml` must exist on
   the commit you will tag. (Until this branch merges, `main` still carries the
   upstream package identity and the workflow's name/`repository.url` would not
   match the trusted publisher.)

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:ecea7a253dd32108c857f4226d53991f93918f1096225c660e50cc436c465cfe -->

   **Merge ordering vs. the pinned package.** The extension and README pin
   `@tomkabel/google-ai-mode-mcp@1.1.1`. The workflow that stages a release via
   the trusted publisher must be on `main` before it can be tagged. Until the
   newly staged version is approved, the pin returns `E404`, the pi surface
   cannot start, and `npm run check:harness:spawn` reports `E09_spawn_failed`.
   Keep the literal pin to prevent drift to another version.

<!-- /coderabbit-ai-generated:v1 -->
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:20ddd27cc0d13753e09cd849f32b1379c340b02130ab279ac38df6ab773c9269 -->

2. **Prepare the version and GitHub environment before starting the 2-day
   window.** npm applies one uniqueness constraint across staged and published
   versions ([npm-stage docs](https://docs.npmjs.com/cli/v11/commands/npm-stage/)).
   The measured `1.1.1` stage occupies the version in `package.json`, so the
   workflow cannot stage it again while that stage exists.

   - **Reject the pending `1.1.1` stage** (the current-version path). First check
     `npm stage list @tomkabel/google-ai-mode-mcp` and
     `npm view @tomkabel/google-ai-mode-mcp versions --json`. If the recorded stage is
     still pending, run `npm stage reject 67a5e5c4-07f4-4981-b950-8c0df0b6aec0`
     with interactive 2FA, then verify that `1.1.1` is neither staged nor
     published. The workflow will re-stage it after the `v1.1.1` tag is pushed.
     The older `1.1.0` stage does not block this path.
   - **Prepare a new version** if `1.1.1` has already been approved or the
     existing stage should be kept. Choose a version that is neither staged nor
     published; update `package.json`, `package-lock.json`, the extension and
     README pins together and merge those changes to `main`. Do not pre-stage
     it: the workflow must stage it through the new connection. Update the
     version-specific acceptance commands below when following this path.

   Create the GitHub environment `npm-publish` with required reviewers
   (Settings → Environments) for the runner's human approval gate.

<!-- /coderabbit-ai-generated:v1 -->
3. **Configure the trusted publisher** at
   `https://www.npmjs.com/package/@tomkabel/google-ai-mode-mcp/access`:

   | Field | Value |
   | --- | --- |
   | Publisher | GitHub Actions |
   | Organization or user | `tomkabel` |
   | Repository | `google-ai-mode-mcp` |
   | Workflow filename | `publish.yml` (filename only) |
   | Environment name | `npm-publish` |
   | Allow `npm publish` | **leave unticked** |
   | Allow `npm dist-tag` | leave unticked |

   This must be done in a browser with 2FA. Since August 2026 a 2FA-bypass token
   can no longer change trusted-publishing configuration at all, so no CLI or
   token path exists for this step.

   Leaving both boxes unticked is the strongest documented posture: the
   connection may only submit packages for review (`npm stage publish` is always
   allowed for new connections), and never lands a version on the registry by
   itself.

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:c76fdda5b477225d0264302bd07ef9b2e975109e22bd72dd4b92ec887ac45f8d -->

4. **Validate the connection within 2 days.** After completing step 2 and
   creating the connection, push the tag matching `package.json`: `v1.1.1` on
   the current-version path, or the matching tag for the new version. Either way,
   the first tag must be cut after the workflow is on `main`. The workflow should
   stage the free version through the connection's OIDC exchange; check the run for a
   successful stage and no `ENEEDAUTH`.

   Approving the old stage ships it but does not exercise this connection. After
   the workflow stages the new artifact, approve that stage with interactive 2FA
   to ship it. Whether a successful staged publish alone validates the
   connection before expiry remains unverified (see ADR 0002); check the
   connection's status and resolve any expiry before relying on it.

<!-- /coderabbit-ai-generated:v1 -->
5. **Only after a green release**, set Publishing access to
   **"Require two-factor authentication and disallow bypass 2fa tokens
   (recommended)"**, then revoke any leftover automation token on the account.
   Setting this first would lock you out of finishing step 3/4 if something goes
   wrong, which is why the docs put it after validation.
6. **Add a tag-protection ruleset** for `v*` so only maintainers can create the
   refs that publish.

## What the workflow does

Triggered by a `v*` tag push or manually (`workflow_dispatch`). It checks out
the tagged commit, pins Node and npm to the exact versions that produced the
verified tarball, builds, requires the tag to equal `package.json`'s version,
runs `npm run check:code`, runs the V2 posture gate, and then stages the release.
The runner holds `contents: read` and `id-token: write` and nothing else; the
repository's default workflow permission is `read`.

Two deliberate choices that are easy to "fix" wrongly:

- **`npm install -g npm@12.2.3` and `node-version: 24.22.3` are reproducible-build
  pins, not decoration.** V1 (`E10_published_artifact_mismatch`) compares the
  registry shasum against a `npm pack` run *on the local machine*. If the runner
  packs with a different npm major, the gzip bytes differ and a genuine pass
  turns into a false red. Pin both, or expect E10 noise.
- **`npm run build` is explicit because npm 12 turned install-time scripts off by
  default.** Do not rely on the `prepare` lifecycle running under `npm ci`.

The workflow does **not** run `npm run check:harness`. That check is
machine-local by design, and its published-artifact probe is conditional on a
harness actually resolving the pinned package — on a clean runner it verifies
nothing.

## Acceptance

```bash
# V1 — registry artifact == this tree's build (green once 1.1.1 is approved)
node scripts/check-harness-wiring.mjs --deep

# Boot check — every wired surface completes a real MCP tools/list handshake
npm run check:harness:spawn

# V2 — pipeline posture + disclosure honesty (must be green)
node scripts/check-publish-posture.mjs

# V2 as a selftest: 17 structural mutations, each must be caught
node scripts/check-publish-posture.mjs --mutate

# Attestation readability — run in a SEPARATE consumer project, and only once a
# release is published. Running `npm audit signatures` at THIS repo's root checks
# the repo's own DEPENDENCIES, not @tomkabel/google-ai-mode-mcp, so a green exit
# there proves nothing about our release. A successful run also does NOT require
# an attestation from every dependency, only that the ones present verify.
tmp="$(mktemp -d)"; (cd "$tmp" && npm init -y >/dev/null \
  && npm install @tomkabel/google-ai-mode-mcp@1.1.1 \
  && npm audit signatures); rm -rf "$tmp"
```

## Known gaps and unverified items

- **`P13_attestation_absent` and `P14_registry_unreadable` have never fired
  LIVE.** The repository is public now, so V2 takes that branch on every run, but
  neither code can fire until a version is published. Their branches are covered
  deterministically instead: `tests/publish-posture-registry.test.ts` injects the
  registry's answer with `--registry-versions` and asserts an unpublished version
  is `SKIPPED_registry_unpublished` while a genuine read error stays
  `P14_registry_unreadable`. `P14` is deliberately fail-closed — a registry that
  cannot be read is reported as a failure, never as "no attestation".
- **The unpublished-vs-unreadable classification no longer depends on npm's log
  level.** It used to: `--silent`, or `npm_config_loglevel=silent` from any
  caller, removes npm's human-facing error text, so one unchanged registry state
  reported a failure with exit 1 when silenced and a skip with exit 0 when not.
  Both V1 (`check-harness-wiring`) and V2 (`check-publish-posture`) now decide
  from the registry's own version LIST — command output, which survives a
  log-level change. `npm run check:harness:selftest` drives the unpublished branch
  with an injected registry answer and asserts the verdict is identical at both
  levels, and `tests/publish-posture-registry.test.ts` does the same for V2.
- **npm 12 install-script defaults may affect consumers.** npm 12 sets
  `allowScripts` off, so a dependency's `postinstall` no longer runs on a plain
  install. If `patchright` downloads a browser in its `postinstall`, a fresh
  consumer install will no longer fetch it. This has not been measured here;
  the probe is a clean-room `npm ci` on npm 12.2.3 followed by a launch attempt.
- **The Dependabot queue in this repository is stuck** (three jobs `queued`
  since 2026-11-20T13:22:11Z) while ordinary workflows run normally. Unrelated to
  publishing, but do not read that queue as "Actions is down".
- **The workflow has never run.** Its first real execution is the validation
  publish in step 4; the structural invariants are enforced by V2, not by
  experience.
- **V2 degrades to `SKIPPED_visibility_unprobed` when it cannot reach `gh`.**
  That is deliberate — a gate that cannot read the live visibility must not
  invent one — but it means a green run has to be read together with the skip
  count. Two skips means the disclosure was checked for *presence* only, not for
  freshness. `SKIPPED_attestations_repo_private` is the expected steady state
  while this repository is private.
