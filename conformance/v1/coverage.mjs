#!/usr/bin/env bun
/**
 * Takoform v1 Conformance Requirement Coverage Reporter.
 *
 * Audits requirements.json against real check registrations in probe.mjs
 * (rec.check / rec.fail) and test declarations in v1-conformance.test.mjs
 * (test("[REQ-ID] ...")).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REQ_FILE = path.join(__dirname, "requirements.json");
const PROBE_FILE = path.join(__dirname, "probe.mjs");
const TEST_FILE = path.join(__dirname, "v1-conformance.test.mjs");

const REQ_ID_RE = /\b(?:CORE|SETT)-[A-Z0-9]+-\d{2}\b/g;

function extractProbeCoverage(source) {
  // Match rec.check("id", [ ... ], ...) and rec.fail("id", [ ... ], ...)
  // (intentionally excludes rec.skip so skipped-only stubs do not count as probe coverage)
  const map = new Map(); // reqId -> Set<checkId>
  const callRe = /\brec\.(?:check|fail)\(\s*["'`]([^"'`]+)["'`]\s*,\s*\[([\s\S]*?)\]/g;
  let m;
  while ((m = callRe.exec(source)) !== null) {
    const checkId = m[1];
    const arrBody = m[2];
    const ids = arrBody.match(REQ_ID_RE) || [];
    for (const id of ids) {
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(checkId);
    }
  }
  return map;
}

function extractTestCoverage(source) {
  // Match test("...", ...) and it("...", ...) names containing [REQ-ID] tags
  const map = new Map(); // reqId -> Set<testTitle>
  const testRe = /\b(?:test|it)\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*)\1/g;
  let m;
  while ((m = testRe.exec(source)) !== null) {
    const title = m[2];
    const ids = title.match(REQ_ID_RE) || [];
    for (const id of ids) {
      if (!map.has(id)) map.set(id, new Set());
      map.get(id).add(title);
    }
  }
  return map;
}

export function computeCoverage() {
  const reqDoc = JSON.parse(fs.readFileSync(REQ_FILE, "utf8"));
  const probeSrc = fs.existsSync(PROBE_FILE) ? fs.readFileSync(PROBE_FILE, "utf8") : "";
  const testSrc = fs.existsSync(TEST_FILE) ? fs.readFileSync(TEST_FILE, "utf8") : "";

  const probeMap = extractProbeCoverage(probeSrc);
  const testMap = extractTestCoverage(testSrc);

  const knownIds = new Set(reqDoc.requirements.map((r) => r.id));
  const unknownReferenced = new Set();
  for (const id of [...probeMap.keys(), ...testMap.keys()]) {
    if (!knownIds.has(id)) unknownReferenced.add(id);
  }

  const rows = reqDoc.requirements.map((r) => {
    const probeChecks = [...(probeMap.get(r.id) || [])];
    const testNames = [...(testMap.get(r.id) || [])];
    const covered = probeChecks.length > 0 || testNames.length > 0;
    return {
      id: r.id,
      class: r.class,
      section: r.section,
      text: r.text,
      inProbe: probeChecks.length > 0,
      inTests: testNames.length > 0,
      covered,
      probeChecks,
      testCount: testNames.length,
    };
  });

  const byClass = (cls) => {
    const subset = rows.filter((r) => r.class === cls);
    const cov = subset.filter((r) => r.covered).length;
    const probeCov = subset.filter((r) => r.inProbe).length;
    const testCov = subset.filter((r) => r.inTests).length;
    return { total: subset.length, covered: cov, inProbe: probeCov, inTests: testCov };
  };

  const core = byClass("core");
  const settlement = byClass("settlement");
  const total = {
    total: rows.length,
    covered: rows.filter((r) => r.covered).length,
    inProbe: rows.filter((r) => r.inProbe).length,
    inTests: rows.filter((r) => r.inTests).length,
  };
  const uncovered = rows.filter((r) => !r.covered).map((r) => r.id);

  return {
    protocol: reqDoc.protocol,
    core,
    settlement,
    total,
    uncovered,
    unknownReferenced: [...unknownReferenced],
    rows,
  };
}

function formatTable(report) {
  const lines = [];
  lines.push(`Takoform v1 Requirement Coverage (${report.protocol})`);
  lines.push("");
  lines.push(`  Core:       ${report.core.covered}/${report.core.total} covered (probe: ${report.core.inProbe}, test suite: ${report.core.inTests})`);
  lines.push(`  Settlement: ${report.settlement.covered}/${report.settlement.total} covered (probe: ${report.settlement.inProbe}, test suite: ${report.settlement.inTests})`);
  lines.push(`  Total:      ${report.total.covered}/${report.total.total} covered`);
  lines.push("");

  const header = `${"ID".padEnd(16)} ${"Class".padEnd(11)} ${"Probe".padEnd(6)} ${"Tests".padEnd(6)} ${"Status".padEnd(8)} Section`;
  lines.push(header);
  lines.push("-".repeat(header.length + 24));
  for (const r of report.rows) {
    lines.push(
      `${r.id.padEnd(16)} ${r.class.padEnd(11)} ${(r.inProbe ? "yes" : "-").padEnd(6)} ${(r.inTests ? "yes" : "-").padEnd(6)} ${(r.covered ? "OK" : "MISS").padEnd(8)} ${r.section}`
    );
  }

  if (report.uncovered.length > 0) {
    lines.push("");
    lines.push(`Uncovered requirements (${report.uncovered.length}): ${report.uncovered.join(", ")}`);
  }
  if (report.unknownReferenced.length > 0) {
    lines.push("");
    lines.push(`Unknown requirement IDs referenced (${report.unknownReferenced.length}): ${report.unknownReferenced.join(", ")}`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const args = new Set(process.argv.slice(2));
  const strict = args.has("--strict");
  const json = args.has("--json");

  const report = computeCoverage();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTable(report));
  }

  if (strict && (report.uncovered.length > 0 || report.unknownReferenced.length > 0)) {
    process.exit(1);
  }
}
