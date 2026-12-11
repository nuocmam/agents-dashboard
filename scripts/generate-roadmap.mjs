#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  archiveCurrentPage,
  assertPublicSafe,
  formatCST,
  readVersions,
  writeArchiveIndex,
  writeVersions,
} from "./archive-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const REPO = process.env.TARGET_REPO || "nuocmam/interesting-math-67";
const DECK_DIR = process.env.DECK_DIR || path.join(os.homedir(), "deck.grok.me");
const GIT_REPO_DIR = process.env.TARGET_GIT_DIR || path.join(DECK_DIR, "interesting-math-67");
const CLAIMS_PATH = path.join(DECK_DIR, "im67-rewrite-tools", "claims.md");
const INVARIANTS_PATH = path.join(DECK_DIR, "im67-rewrite-tools", "invariants-candidates.md");
const PROPOSAL_PATH = path.join(DECK_DIR, "im67-rewrite-tools", "proposal-explainer-gate-scope.md");
const OUT_PATH = path.join(ROOT_DIR, "data", "roadmap.json");
const ROADMAP_DIR = path.join(ROOT_DIR, "roadmap");
const ROADMAP_INDEX_PATH = path.join(ROADMAP_DIR, "index.html");
const VERSIONS_PATH = path.join(ROADMAP_DIR, "versions.json");

function runReadOnly(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20000,
    });
  } catch {
    return "";
  }
}

function readSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function gitShowMain(relPath) {
  return runReadOnly("git", ["-C", GIT_REPO_DIR, "show", `origin/main:${relPath}`]);
}

function formatDateCST(dateInput) {
  const full = formatCST(dateInput);
  return full === "Unknown" ? "Unknown" : full.slice(0, 10);
}

function fetchPRs(state, limit = 100) {
  const fields =
    state === "merged"
      ? "number,title,headRefName,mergedAt,mergeCommit,url"
      : "number,title,headRefName,isDraft,createdAt,updatedAt,url";
  const raw = runReadOnly("gh", [
    "pr",
    "list",
    "--repo",
    REPO,
    "--state",
    state,
    "--limit",
    String(limit),
    "--json",
    fields,
  ]);
  if (!raw.trim()) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function parseInvariants(md) {
  const lines = md.split(/\r?\n/);
  const sectionG = [];
  let inG = false;
  let afCount = 0;

  for (const line of lines) {
    if (/^##\s+G\./.test(line)) {
      inG = true;
      continue;
    }
    if (inG && /^##\s+/.test(line)) {
      inG = false;
      continue;
    }
    if (!inG) {
      if (/^\|\s*[A-F]\d+\s*\|/.test(line)) afCount += 1;
      continue;
    }
    const m = line.match(/^\|\s*(G\d+)\s*\|\s*(.+)$/);
    if (!m) continue;
    const id = m[1];
    const rest = m[2].replace(/\|\s*$/, "");
    // Split carefully: columns are Candidate | Settle by | Risk, but Candidate may contain math |x|
    // Match from the end: last two pipe-separated columns are Settle by and Risk
    const cells = rest.split(/\s+\|\s+/);
    const risk = (cells[cells.length - 1] || "").replace(/\*\*/g, "").trim();
    const settle = (cells[cells.length - 2] || "").replace(/\*\*/g, "").trim();
    const candidate = cells.slice(0, -2).join(" | ").trim();
    const prMatch = settle.match(/#(\d+)/);
    const pr = prMatch ? Number(prMatch[1]) : null;
    let status = "unstarted";
    if (/counterexample/i.test(settle)) {
      status = "countered";
    } else if (/proven/i.test(settle)) {
      status = "proven";
    }
    sectionG.push({
      id,
      pr,
      status,
      title: candidate.split(":")[0].replace(/`/g, "").trim(),
      settle,
      risk,
    });
  }

  return {
    afTotal: afCount,
    sectionG,
    gTotal: sectionG.length,
    gProven: sectionG.filter((x) => x.status === "proven").length,
    gCountered: sectionG.filter((x) => x.status === "countered").length,
    gUnstarted: sectionG.filter((x) => x.status === "unstarted").length,
  };
}

function parseGateTimings(claimsText) {
  const runs = [];
  for (const line of claimsText.split(/\r?\n/)) {
    const m = line.match(
      /gates:\s+([^\s@]+)\s+@\s+[0-9a-f]+\s+released the gate slot;\s+(PASSED|FAILED)[^(]*\((\d+)\s*min\).*?\|\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+CST)/i
    );
    if (m) {
      runs.push({
        branch: m[1],
        result: m[2].toUpperCase(),
        minutes: Number(m[3]),
        atCST: m[4],
      });
    }
  }
  return runs;
}

function parsePastFixes(md) {
  const lines = md.split(/\r?\n/);
  let tableRows = 0;
  let prAuditRows = 0;
  for (const line of lines) {
    if (/^\|\s*(?:#\d+|[0-9a-f]{7,10})\s*\|/.test(line)) {
      if (/^\|\s*#\d+(?:–#\d+)?\s*\|/.test(line)) {
        prAuditRows += 1;
      } else {
        tableRows += 1;
      }
    }
  }
  const currentMatch = md.match(/current through\s+#(\d+)/i);
  return {
    commitRows: tableRows,
    prAuditRows,
    totalRows: tableRows + prAuditRows,
    auditedThroughPR: currentMatch ? Number(currentMatch[1]) : null,
  };
}

function prRef(prMap, num) {
  const item = prMap.get(num);
  return {
    number: num,
    state: item ? item.state : "unknown",
    isDraft: item ? Boolean(item.isDraft) : false,
    title: item ? item.title : `PR #${num}`,
    url: `https://github.com/${REPO}/pull/${num}`,
    mergedAtCST: item?.mergedAt ? formatCST(item.mergedAt) : null,
  };
}

function parseNoteArg(argv) {
  const idx = argv.indexOf("--note");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1].trim();
  return "Refreshed live roadmap data from repository sources and GitHub PRs.";
}

function stampRoadmapHtml(html, version, updatedAtCST) {
  let out = html;
  out = out.replace(
    /<title>[^<]*<\/title>/,
    `<title>Engineering Roadmap (v${version}) — interesting-math-67</title>`
  );
  out = out.replace(
    /<h1>Engineering Roadmap(?:\s*<span class="ver-pill">[^<]*<\/span>)?<\/h1>/,
    `<h1>Engineering Roadmap <span class="ver-pill">v${version}</span></h1>`
  );
  if (!out.includes(".ver-pill")) {
    out = out.replace(
      "      /* KPI Grid */",
      `      .ver-pill {
        display: inline-block;
        vertical-align: middle;
        margin-left: 0.4rem;
        font-family: var(--font-mono);
        font-size: 0.78rem;
        font-weight: 700;
        padding: 0.18rem 0.55rem;
        border-radius: 999px;
        color: var(--teal);
        background: var(--teal-bg);
        border: 1px solid var(--teal-border);
      }

      /* KPI Grid */`
    );
  }
  if (!out.includes("./archive/")) {
    out = out.replace(
      `<a class="nav-pill" href="../orchestration/">Orchestration Map →</a>`,
      `<a class="nav-pill" href="../orchestration/">Orchestration Map →</a>\n            <a class="nav-pill" href="./archive/">Previous versions</a>`
    );
  }
  out = out.replace(
    /<span class="meta-chip">Updated: <strong id="generated-at">[^<]*<\/strong><\/span>/,
    `<span class="meta-chip">Version: <strong id="page-version">v${version}</strong></span>\n            <span class="meta-chip">Updated: <strong id="generated-at">${updatedAtCST}</strong></span>`
  );
  out = out.replace(
    /<span class="meta-chip">Version: <strong id="page-version">[^<]*<\/strong><\/span>\s*<span class="meta-chip">Version: <strong id="page-version">[^<]*<\/strong><\/span>/,
    `<span class="meta-chip">Version: <strong id="page-version">v${version}</strong></span>`
  );
  return out;
}

function main() {
  const now = new Date();
  const nowCST = formatCST(now);
  const note = parseNoteArg(process.argv.slice(2));
  const versionsData = readVersions(VERSIONS_PATH);

  // Archive current live version before overwriting
  const currentEntry = versionsData.versions.find((v) => v.version === versionsData.latest);
  if (currentEntry) {
    const archived = archiveCurrentPage({
      sectionDir: ROADMAP_DIR,
      versionEntry: currentEntry,
      extraDataPath: OUT_PATH,
      extraDataFilename: "roadmap.json",
      dataUrlFrom: "../data/roadmap.json",
      dataUrlTo: "./roadmap.json",
    });
    if (archived) {
      console.log(`Archived roadmap v${currentEntry.version} -> roadmap/archive/v${currentEntry.version}/`);
    }
  }

  const nextVersion = (versionsData.latest || 0) + 1;
  const openPRs = fetchPRs("open", 100);
  const mergedPRs = fetchPRs("merged", 100);
  const prMap = new Map();
  for (const p of mergedPRs) prMap.set(p.number, { ...p, state: "merged" });
  for (const p of openPRs) prMap.set(p.number, { ...p, state: "open" });

  const claimsText = readSafe(CLAIMS_PATH);
  const invariantsText = readSafe(INVARIANTS_PATH);
  const proposalText = readSafe(PROPOSAL_PATH);
  const pastFixesText = gitShowMain("test/past-fixes-inventory.md");

  const inv = parseInvariants(invariantsText);
  const gateRuns = parseGateTimings(claimsText);
  const pastFixes = parsePastFixes(pastFixesText);

  const mainHeadSha = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "rev-parse",
    "--short",
    "origin/main",
  ]).trim();
  const mainHeadTimeRaw = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "show",
    "-s",
    "--format=%cI",
    "origin/main",
  ]).trim();

  const testFilesCount = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "ls-tree",
    "-r",
    "--name-only",
    "origin/main",
    "test/",
  ])
    .split(/\r?\n/)
    .filter((f) => f.endsWith(".test.mjs")).length;

  const siteFilesCount = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "ls-tree",
    "-r",
    "--name-only",
    "origin/main",
    "site/",
  ])
    .split(/\r?\n/)
    .filter(Boolean).length;

  const propTestFilesCount = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "ls-tree",
    "-r",
    "--name-only",
    "origin/main",
    "test/",
  ])
    .split(/\r?\n/)
    .filter((f) => f.includes("property-") && f.endsWith(".test.mjs")).length;

  const recentGateMinutes = gateRuns.slice(-8);
  const passedGateRuns = gateRuns.filter((r) => r.result === "PASSED");
  const latestPassedGate = passedGateRuns[passedGateRuns.length - 1] || null;
  const failedGateRuns = gateRuns.filter((r) => r.result === "FAILED");

  const explainerSkipApproved = /Jack approved it on 2026-12-11 at 05:43 CST/i.test(proposalText);

  const roadmap = {
    version: nextVersion,
    generatedAtCST: nowCST,
    repo: REPO,
    repoUrl: `https://github.com/${REPO}`,
    mainHead: {
      sha: mainHeadSha || "unknown",
      atCST: mainHeadTimeRaw ? formatCST(mainHeadTimeRaw) : "Unknown",
    },
    summary: {
      openPRs: openPRs.length,
      draftPRs: openPRs.filter((p) => p.isDraft).length,
      readyOpenPRs: openPRs.filter((p) => !p.isDraft).length,
      mergedPRsSampled: mergedPRs.length,
      testFilesOnMain: testFilesCount || null,
      propertyTestFilesOnMain: propTestFilesCount || null,
      siteFilesOnMain: siteFilesCount || null,
      sectionGTotal: inv.gTotal,
      sectionGProven: inv.gProven,
      sectionGCountered: inv.gCountered,
      sectionGUnstarted: inv.gUnstarted,
    },
    standingGoals: [
      {
        id: "goal-1",
        number: 1,
        title: "Make It 100× Faster",
        owner: "claude",
        summary:
          "Cut build, test, and browser gate latency without dropping coverage, starting with the explainer gate bottleneck.",
        measures: [
          {
            label: "Full gate run baseline",
            value: "~130 min (~95 min explainers)",
            source: "proposal-explainer-gate-scope.md (2026-12-11)",
          },
          {
            label: "Latest passed full gate (#403)",
            value: latestPassedGate ? `${latestPassedGate.minutes} min` : "Unknown",
            source: "claims.md gate log",
          },
          {
            label: "Projected tool-PR gate time after #453",
            value: "~35 min (~95 min saved per tool PR)",
            source: "proposal-explainer-gate-scope.md",
          },
          {
            label: "Overall 100× runtime target",
            value: "Unmeasured end-to-end (no single benchmark yet)",
            source: "Honest gap: tracked per-stage (build ~8.7–10.7s, gates ~81–130m)",
          },
        ],
        done: [
          "Parallel explainer workers & no success screenshots under gate (#384)",
          "Deterministic contrast gate after animations settle (#392)",
          "Fast feedback loop: test:changed, pre-push hook, gates --bail (#403)",
        ],
        inProgress: [
          "Skip explainers stage when built explainer pages & verifier equal main (#453, approved by Jack 05:43 CST)",
        ],
        next: [
          "Jack vote #2 (DELETE): replace full 5,969-file smoke-offline sweep on every PR with scoped/sampled check (extends Backlog 5)",
          "Jack vote #3 (DELETE): skip 69,885-element contrast gate when HTML/CSS/tokens equal origin/main",
          "Jack vote #5/#6/#12: scope whats-new.mjs to learner PRs, simplify committed site/ workflow, and remove/replace single gate lock (#387) once gate load drops",
        ],
        prs: [384, 392, 403, 453].map((n) => prRef(prMap, n)),
      },
      {
        id: "goal-2",
        number: 2,
        title: "Delete Half the Codebase Safely",
        owner: "codex",
        summary:
          "Eliminate dead code, unused exports, and duplicated helpers while proving generated site output stays byte-identical.",
        measures: [
          {
            label: "Authored code baseline (2026-12-07)",
            value: "73,096 lines across 1,161 files",
            source: "docs/reachability-prune-report.md (origin/main)",
          },
          {
            label: "Merged prunes so far",
            value: "#367 (−4 files, −39.6 KB dup codecs), #376, #399",
            source: "docs/goal2-prune-report.md & merged PRs",
          },
          {
            label: "Staged local cuts (gate-pending)",
            value: "~661 net lines across 4 SAT/gcd refactors",
            source: "claims.md (2026-12-11 04:25–04:51 CST)",
          },
          {
            label: "Progress toward 50% deletion target",
            value: "Under 2% deleted; 50% cut not yet safely achievable",
            source: "docs/reachability-prune-report.md (clone scan: 8.65% overlap, mostly exercise layouts)",
          },
        ],
        done: [
          "Pruned duplicate SAT plans, aliases, and unused exports (#367)",
          "Whole-program reachability audit & prune (#376)",
          "Pruned unreferenced verifier exports (#399, report #400)",
          "Re-verified current main exports, deps (0 runtime / 6 dev), CSS, assets, routes, tests, and site/ (no safe whole-file removals)",
        ],
        inProgress: [
          "Opening draft PRs for staged local cuts: SAT graph packing (~219 lines), SAT bounds checks (~430 lines), shared gcd (12 lines), duplicate SAT module",
        ],
        next: [
          "Jack vote #4 (DELETE, in progress): replace 534.76 MB of committed JSON fixtures in test/fixtures/ with compact seeded generators / boundary fixtures (codex/delete-giant-fixtures)",
          "Jack vote #9 (DELETE): remove 5 WebGL 3D backdrops (src/bg3d/*.frag) & backdrop test surface (Claude)",
          "Jack vote #7/#8 (SIMPLIFY): consolidate SAT/probstat/ML duplicates & simplify legacy redirects + 200 frozen src/versions/ snapshots",
        ],
        prs: [367, 376, 399, 400].map((n) => prRef(prMap, n)),
      },
      {
        id: "goal-3",
        number: 3,
        title: "Turn Every Fixed Bug into a Property Test",
        owner: "codex",
        summary:
          "Audit every merged bug fix against the historical inventory and add failing-first seeded property tests for any uncovered defect.",
        measures: [
          {
            label: "Inventoried historical fixes & PR audits",
            value: `${pastFixes.totalRows} rows (${pastFixes.commitRows} commits, ${pastFixes.prAuditRows} PR audits)`,
            source: "test/past-fixes-inventory.md (origin/main)",
          },
          {
            label: "Merged audit coverage on main",
            value: pastFixes.auditedThroughPR ? `Through PR #${pastFixes.auditedThroughPR}` : "Through PR #401",
            source: "test/past-fixes-inventory.md (#404)",
          },
          {
            label: "Queued audit coverage",
            value: "Through #408 in draft PR #450; #403 in progress",
            source: "PR #450 & claims.md Backlog 11",
          },
          {
            label: "Test suite on main",
            value: `${testFilesCount} test files (${propTestFilesCount} named property-*.test.mjs)`,
            source: "git ls-tree origin/main test/",
          },
        ],
        done: [
          "Seeded property batches & audits through #380 (#351, #353, #356, #372, #377, #378, #382)",
          "Audited #381–#397 (#398) and #398–#401 (#404) with zero uncovered bugs remaining",
          "Fuzz properties for deck import and expression parser (#401)",
        ],
        inProgress: [
          "Draft PR #450: #402 revision-set property & audit through #408 (queued for gates)",
          "Backlog 11: auditing newly merged #403 for property-test coverage",
        ],
        next: [
          "Backlog 17: re-audit merged fixes after the current Claude/Codex/Neon batch lands",
        ],
        prs: [377, 378, 382, 398, 401, 404, 450].map((n) => prRef(prMap, n)),
      },
      {
        id: "goal-4",
        number: 4,
        title: "Find All Implicit Invariants & Prove or Counter",
        owner: "neon",
        summary:
          "Enumerate implicit state, multi-tab, UI, and build invariants; prove them exhaustively/with seeded models or fix counterexamples.",
        measures: [
          {
            label: "Sections A–F (earlier invariants)",
            value: `${inv.afTotal} candidates (all settled except B1 held for Jack)`,
            source: "invariants-candidates.md & PR #383",
          },
          {
            label: "Section G counterexamples found & fixed",
            value: `${inv.gCountered} bugs reproduced & fixed in draft PRs`,
            source: "invariants-candidates.md Section G",
          },
          {
            label: "Section G invariants proven",
            value: `${inv.gProven} proven in draft PRs`,
            source: "invariants-candidates.md Section G",
          },
          {
            label: "Section G unstarted backlog",
            value: `${inv.gUnstarted} claimed unstarted (G${inv.gTotal - inv.gUnstarted + 1}–G${inv.gTotal})`,
            source: "invariants-candidates.md & claims.md",
          },
        ],
        done: [
          "Sections A–F closed on main: A1 (#385), A2/A3 (#357), A4 (#353), C4/E1/E3 (#359), F2 (#373), F3 (#372), contracts (#395), summary (#383)",
        ],
        inProgress: [
          `${inv.gProven + inv.gCountered} Section G draft PRs open and queued for full gates (#409–#454: ${inv.gCountered} counterexample fixes + ${inv.gProven} proofs)`,
          "Active work on G31–G32 in im67-neon",
        ],
        next: [
          "G33–G36+ (learner lock gating, gentler-card/choice-shuffle, progress summary bar bounds)",
          "Jack vote #10 (SIMPLIFY): verify two-tab linearizability once Claude consolidates localStorage into one atomic compare-and-merge store",
        ],
        prs: [357, 359, 373, 383, 385, 395, 409, 411, 414, 452, 454].map((n) => prRef(prMap, n)),
      },
    ],
    mistakeRoadmap: [
      {
        id: "phase-1",
        phase: "Phase 1",
        title: "Stop Repeat Mistakes & Lock the Machine",
        status: "done",
        owner: "claude + codex",
        summary:
          "Machine-wide gate lock, verified merge script, pinned toolchain/formatter, source-level client lint, differential checks, live smoke, and storage backups.",
        done: [
          "L1 Gate lock (#387) & L2 Verified merge script (#388)",
          "R4 Pinned Node & Playwright (#389) & S5 Pinned Prettier (#394)",
          "A1/S2 Client source lint & single storage module (#390)",
          "T3 Differential command check (#391), L4 Deterministic contrast (#392), R5 Live smoke (#393)",
          "Gold/heart state contracts (#395), R2 Progress backup preservation (#396), Frozen storage keys & card IDs (#397)",
        ],
        inProgress: [],
        next: [],
        prs: [387, 388, 389, 390, 391, 392, 393, 394, 395, 396, 397].map((n) => prRef(prMap, n)),
      },
      {
        id: "phase-2",
        phase: "Phase 2",
        title: "Faster Feedback, Fuzzing, Coverage & Diagnostics",
        status: "in_progress",
        owner: "claude + codex",
        summary:
          "Catch defects before full gates via changed-file tests, pre-push hooks, parser fuzzing, computer-search card checks, coverage/mutation, and gate history.",
        done: [
          "T6 Parser & import fuzzing (#401) & L7 Hermetic pinned browser (#402)",
          "L3 Fast feedback: test:changed, pre-push hook, gates --bail (#403, merged 2026-12-11 06:03 CST)",
          "Phase 0 strict TypeScript noEmit gate (#408)",
        ],
        inProgress: [
          "R1 Local browser problem report (#405, Codex draft — failed twice at explainers 90s timeout, re-queued after Claude PRs)",
          "T1 Computer-search card checks (#406, #407, #429, #447 — open, queued for gates)",
          "T4 Coverage & mutation pass (#412) & L5 Gate-history / flaky inventory (#413 — open, queued for gates)",
          "Approved explainer-gate-scope skip (#453 — open, queued for gates)",
        ],
        next: [
          "Drain Phase 2 PRs through the single gate slot (#406, #407, #412, #413, #453, then #405)",
        ],
        prs: [401, 402, 403, 405, 406, 407, 408, 412, 413, 453].map((n) => prRef(prMap, n)),
      },
      {
        id: "phase-3",
        phase: "Phase 3",
        title: "Structural Boundaries, Schemas, Codemods & Eval Data",
        status: "in_progress",
        owner: "claude",
        summary:
          "Enforce import boundaries, unify browser launchers, validate explainer schemas, register figure families once, and rename batch modules by topic.",
        done: [],
        inProgress: [
          "S1 Import boundary checks (#420) & A4 Shared launchBrowser helper (#422)",
          "S4 Writing/PR-text checks (#424) & A2 Explainer field schema (#426)",
          "No-comments sweep across hooks/shell/CSS (#427)",
          "A3 Step 1 SAT figure-family registry (#428) & I2 Spoiler eval dataset/scorer (#442, no paid model run)",
          "C1 AST move tool + deep file renames (#445) & A3 Step 3 part 1 ML topic renames (#448)",
        ],
        next: [
          "Backlog 14 parts 2–4: rename mathml, discrete + probstat, and sat-final-geometry modules via npm run move",
          "Backlog 15: card checks batch 6 (heavy searches run only when gate slot is idle)",
          "Backlog 17: rename batch-named test files to match topic modules",
        ],
        prs: [420, 422, 424, 426, 427, 428, 429, 442, 445, 447, 448].map((n) => prRef(prMap, n)),
      },
    ],
    bottleneck: {
      title: "The Single Gate Slot Bottleneck & Approved Explainer-Skip Fix",
      slotRule: "Only ONE full browser gate run executes on the machine at a time; check, lint, and builds run in parallel (avoiding heavy checks during explainers).",
      fullRunMinutes: 130,
      explainersMinutes: 95,
      explainersCount: 4562,
      toolPRSavingsMinutes: 95,
      queuedClaudePRsSavingsHours: 22,
      approvedAtCST: explainerSkipApproved ? "2026-12-11 05:43 CST" : "Pending",
      fixPR: prRef(prMap, 453),
      recentRuns: recentGateMinutes,
      totalLoggedPassedRuns: passedGateRuns.length,
      totalLoggedFailedRuns: failedGateRuns.length,
      queueOrder: [
        "Claude PRs in order (#406, #407, #412, #413, #420–#448, #453)",
        "Codex #405 retry (two prior 90s explainers timeouts under load/low disk)",
        `Neon Goal 4 drafts (${inv.gProven + inv.gCountered} open: #409–#454)`,
        "New PRs (#450, staged Goal 2 cuts)",
      ],
    },
    timeline: [
      { dateCST: "2026-12-03", title: "Standing goals & claims.md established; nightly gate disabled", prs: [], tag: "ops" },
      { dateCST: "2026-12-05", title: "No-comments lint enforced (#347); A2/A3 gold-ledger race fixed (#357)", prs: [347, 357], tag: "goal-4" },
      { dateCST: "2026-12-06", title: "Gate time-limits & vacuity checks (#359); Goal 2 first prune (#367)", prs: [359, 367], tag: "goal-2" },
      { dateCST: "2026-12-07", title: "Offline F2 cache-version fix (#373); reachability prune (#376); all 200 cards tagged (#379)", prs: [373, 376, 379], tag: "milestone" },
      { dateCST: "2026-12-08", title: "Explainer parallel speed-up (#384); A1 lost-catch fixed (#385); Phase 1 #387–#392 merged", prs: [384, 385, 387, 392], tag: "phase-1" },
      { dateCST: "2026-12-09", title: "Phase 1 completed (#393–#397); Goal 3 audit through #397 (#398); verifier prune (#399)", prs: [393, 397, 398, 399], tag: "phase-1" },
      { dateCST: "2026-12-10", title: "Fuzzing (#401), hermetic browser (#402), strict TS gate (#408); Neon starts Section G", prs: [401, 402, 408], tag: "phase-2" },
      { dateCST: "2026-12-11", title: "Goal 3 audit through #401 (#404); #403 fast-feedback merged; Jack approves explainer-skip (#453); Neon reaches G30 (#454)", prs: [403, 404, 453, 454], tag: "today" },
    ],
    waitingOnJack: [
      {
        topic: "Stacked Rename PRs (#445, #448, #455, #457, #458, #460)",
        question: "Each of Claude's 6 stacked rename PRs needs a ~130-min full gate run on its own; approve running them through one combined gate run instead?",
        scope: "Gate Queue",
      },
      {
        topic: "Jack's 07:26 CST Votes Applied (11 Actionable, 2 Kept)",
        question: "All 6 Delete (#1–#4, #9, #12) and 5 Simplify (#5–#8, #10) votes are now claimed in claims.md for claude, codex, and neon; #11 (no-comments) and #13 (zero runtime deps) kept.",
        scope: "Applied 2026-12-11",
      },
      {
        topic: "Next Scheduled Handoff (Mon Dec 14)",
        question: "Weekly audit rerun prompt for Claude due Monday Dec 14 after 6:00 AM CST (mini tmux provides prompt).",
        scope: "Scheduled",
      },
    ],
    sectionGDetail: inv.sectionG,
  };

  const jsonString = JSON.stringify(roadmap, null, 2) + "\n";
  assertPublicSafe(jsonString, "data/roadmap.json");
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, jsonString, "utf8");

  if (fs.existsSync(ROADMAP_INDEX_PATH)) {
    const html = fs.readFileSync(ROADMAP_INDEX_PATH, "utf8");
    const stamped = stampRoadmapHtml(html, nextVersion, nowCST);
    assertPublicSafe(stamped, "roadmap/index.html");
    fs.writeFileSync(ROADMAP_INDEX_PATH, stamped, "utf8");
  }

  versionsData.latest = nextVersion;
  versionsData.versions.push({
    version: nextVersion,
    updatedAtCST: nowCST,
    note,
  });
  writeVersions(VERSIONS_PATH, versionsData);

  writeArchiveIndex({
    sectionDir: ROADMAP_DIR,
    sectionTitle: "Engineering Roadmap",
    sectionSubtitle: "Every published version of the engineering roadmap with self-contained data snapshots for historical walkback.",
    versionsData,
  });

  console.log(
    `Generated roadmap v${nextVersion} (${roadmap.generatedAtCST}): ${roadmap.summary.openPRs} open PRs, ${roadmap.summary.sectionGTotal} Section G invariants (${roadmap.summary.sectionGCountered} countered, ${roadmap.summary.sectionGProven} proven, ${roadmap.summary.sectionGUnstarted} unstarted).`
  );
}

main();
