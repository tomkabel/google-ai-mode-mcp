/**
 * RELEASING.md must keep the two release-ordering clauses that resolve review
 * findings on this PR: the staged-version conflict options before the tag step,
 * and the merge-before-publish ordering for the literal pin. These are process
 * guards, so they get a gate instead of a comment — silent removal turns them
 * red.
 */
import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

const doc = fs.readFileSync(path.resolve(__dirname, "..", "RELEASING.md"), "utf-8");

describe("RELEASING release-ordering clauses", () => {
  it("documents both options for the already-staged version before the tag step", () => {
    expect(doc).toMatch(/npm stage reject/);
    expect(doc).toMatch(/uniqueness constraint/);
    expect(doc).toMatch(/Prepare a new version/);
  });

  it("states the first tag is cut after the workflow is on main", () => {
    expect(doc).toContain("the first tag must be cut");
    expect(doc).toContain("the workflow is on `main`");
  });
});
