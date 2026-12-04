import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  checkMarkdownLinks,
  checkNormativeNeutrality,
  checkRedirects,
  NORMATIVE_FILES,
  PROTOCOL_LANE,
  runSpecChecks,
  sha256Digest,
  validateFreezeManifest,
  validateFreezeTransition,
} from "./check-spec.mjs";

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "takoform-check-spec-"));
  mkdirSync(join(dir, "spec/v1"), { recursive: true });
  const entries = [];
  for (const rel of NORMATIVE_FILES) {
    const isSettlement = rel.endsWith("settlement.md");
    const statusLine = isSettlement ? "Status: Draft, 2026-12-01." : "Status: Frozen, 2026-12-01.";
    const content = `# Doc\n\n${statusLine}\n\n## 1. Section\n\nNeutral text.\n`;
    writeFileSync(join(dir, rel), content, "utf8");
    entries.push({
      path: rel,
      status: isSettlement ? "draft" : "frozen",
      sha256: sha256Digest(Buffer.from(content, "utf8")),
      history: [],
    });
  }
  writeFileSync(
    join(dir, "spec/v1.freeze.json"),
    `${JSON.stringify({ kind: "takoform.spec.freeze", protocol: PROTOCOL_LANE, normativeFiles: entries }, null, 2)}\n`,
    "utf8",
  );
  return dir;
}

describe("check-spec", () => {
  test("passes on a valid frozen neutral spec tree", () => {
    const dir = makeTempRepo();
    try {
      expect(runSpecChecks(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects modified normative bytes against spec/v1.freeze.json", () => {
    const dir = makeTempRepo();
    try {
      writeFileSync(join(dir, "spec/v1/http.md"), "# Tampered\n", "utf8");
      const problems = validateFreezeManifest(dir);
      expect(problems.some((p) => p.includes("digest mismatch for spec/v1/http.md"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects vendor or legacy names inside normative prose", () => {
    const dir = makeTempRepo();
    try {
      writeFileSync(join(dir, "spec/v1/settlement.md"), "# Settlement\n\nUse Stripe here.\n", "utf8");
      const problems = checkNormativeNeutrality(dir);
      expect(problems.some((p) => p.includes("Stripe"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects broken relative links and anchors", () => {
    const dir = makeTempRepo();
    try {
      writeFileSync(join(dir, "spec/v1/README.md"), "# Top\n\nSee [bad](http.md#missing) and [nope](ghost.md).\n", "utf8");
      const problems = checkMarkdownLinks(dir, ["spec/v1/README.md", "spec/v1/http.md"]);
      expect(problems.length).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects broken _redirects targets and anchors", () => {
    const dir = makeTempRepo();
    try {
      mkdirSync(join(dir, "website/public"), { recursive: true });
      writeFileSync(
        join(dir, "website/public/_redirects"),
        "/v1/problems/* /spec/v1/considerations#1-section 302\n/bad /spec/v1/considerations#missing 302\n",
        "utf8",
      );
      const problems = checkRedirects(dir);
      expect(problems.length).toBe(1);
      expect(problems[0]).toContain("#missing");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects missing website/public/_redirects when website exists", () => {
    const dir = makeTempRepo();
    try {
      mkdirSync(join(dir, "website/public"), { recursive: true });
      const problems = checkRedirects(dir);
      expect(problems.some((p) => p.includes("missing required redirect manifest"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects frozen->draft regression, dropped, or reordered history digests", () => {
    const d1 = sha256Digest(Buffer.from("v1", "utf8"));
    const d2 = sha256Digest(Buffer.from("v2", "utf8"));
    const d3 = sha256Digest(Buffer.from("v3", "utf8"));
    const prev = {
      normativeFiles: [{ path: "spec/v1/http.md", status: "frozen", sha256: d2, history: [d1] }],
    };
    const regressed = {
      normativeFiles: [{ path: "spec/v1/http.md", status: "draft", sha256: d3, history: [d1] }],
    };
    const probs = validateFreezeTransition(prev, regressed);
    expect(probs.some((p) => p.includes('cannot regress from "frozen" to "draft"'))).toBe(true);
    expect(probs.some((p) => p.includes("without appending prior digest"))).toBe(true);

    const reordered = {
      normativeFiles: [{ path: "spec/v1/http.md", status: "frozen", sha256: d3, history: [d2, d1] }],
    };
    expect(validateFreezeTransition(prev, reordered).some((p) => p.includes("altered or reordered history"))).toBe(true);

    const validErratum = {
      normativeFiles: [{ path: "spec/v1/http.md", status: "frozen", sha256: d3, history: [d1, d2] }],
    };
    expect(validateFreezeTransition(prev, validErratum)).toEqual([]);
  });

  test("rejects missing Status line and parses leading Frozen keyword over later Draft text", () => {
    const dir = makeTempRepo();
    try {
      const noStatus = "# Doc\n\nNo status header here.\n";
      writeFileSync(join(dir, "spec/v1/http.md"), noStatus, "utf8");
      const manifest = JSON.parse(require("node:fs").readFileSync(join(dir, "spec/v1.freeze.json"), "utf8"));
      manifest.normativeFiles.find((e) => e.path === "spec/v1/http.md").sha256 = sha256Digest(Buffer.from(noStatus, "utf8"));
      writeFileSync(join(dir, "spec/v1.freeze.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      expect(validateFreezeManifest(dir).some((p) => p.includes("missing or unrecognized Status line"))).toBe(true);

      const frozenSupersedes = "# Doc\n\nStatus: Frozen (supersedes Draft), 2026-12-03.\n";
      writeFileSync(join(dir, "spec/v1/http.md"), frozenSupersedes, "utf8");
      manifest.normativeFiles.find((e) => e.path === "spec/v1/http.md").sha256 = sha256Digest(Buffer.from(frozenSupersedes, "utf8"));
      writeFileSync(join(dir, "spec/v1.freeze.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      expect(validateFreezeManifest(dir)).toEqual([]);

      expect(validateFreezeManifest(dir, { baseRef: "nonexistent-ref" }).some((p) => p.includes("cannot read --base"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("allows valid --base commit predating freeze manifest while rejecting missing ref or deleted manifest", () => {
    const dir = makeTempRepo();
    const { spawnSync } = require("node:child_process");
    const { unlinkSync } = require("node:fs");
    const git = (args) => {
      const r = spawnSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    try {
      git(["init", "-q"]);
      writeFileSync(join(dir, "README.md"), "# Initial\n", "utf8");
      git(["add", "README.md"]);
      git(["commit", "-q", "-m", "initial without freeze"]);
      const preFreezeSha = git(["rev-parse", "HEAD"]);

      // Valid commit predating spec/v1.freeze.json -> first introduction allowed
      expect(validateFreezeManifest(dir, { baseRef: preFreezeSha })).toEqual([]);
      // Unreadable / non-existent ref -> fails closed
      expect(validateFreezeManifest(dir, { baseRef: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef" }).some((p) => p.includes("cannot resolve --base"))).toBe(true);

      // Introduce freeze manifest, commit, then delete it at a later commit -> fails closed against that base
      git(["add", "spec/"]);
      git(["commit", "-q", "-m", "add freeze"]);
      const savedManifest = require("node:fs").readFileSync(join(dir, "spec/v1.freeze.json"), "utf8");
      unlinkSync(join(dir, "spec/v1.freeze.json"));
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "delete freeze"]);
      const deletedSha = git(["rev-parse", "HEAD"]);
      writeFileSync(join(dir, "spec/v1.freeze.json"), savedManifest, "utf8");
      expect(validateFreezeManifest(dir, { baseRef: deletedSha }).some((p) => p.includes("existed in history prior to --base"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
