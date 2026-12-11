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
const SECTION_DIR = path.join(ROOT_DIR, "holding-back");
const INDEX_PATH = path.join(SECTION_DIR, "index.html");
const VERSIONS_PATH = path.join(SECTION_DIR, "versions.json");
const OUT_PATH = path.join(ROOT_DIR, "data", "holding-back.json");
const VOTES_PATH = path.join(os.homedir(), "neon3-orchestrator", "votes.json");

function readLatestVotes() {
  if (!fs.existsSync(VOTES_PATH)) return null;
  try {
    const arr = JSON.parse(fs.readFileSync(VOTES_PATH, "utf8"));
    if (!Array.isArray(arr) || !arr.length) return null;
    const latest = arr[arr.length - 1];
    const byRank = new Map();
    for (const v of latest.votes || []) {
      if (typeof v.rank === "number") {
        byRank.set(v.rank, {
          choice: v.choice || "",
          priority: v.priority ?? null,
        });
      }
    }
    return {
      submittedAtCST: latest.submittedAtCST || null,
      byRank,
    };
  } catch {
    return null;
  }
}

function runReadOnly(cmd, args, maxBuffer = 50 * 1024 * 1024) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20000,
      maxBuffer,
    });
  } catch {
    return "";
  }
}

function parseNoteArg(argv) {
  const idx = argv.indexOf("--note");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1].trim();
  return "Audit of past decisions, features, repo size, and gate timings holding back the four standing goals.";
}

function measureRepoBuckets() {
  const raw = runReadOnly("git", ["-C", GIT_REPO_DIR, "ls-tree", "-r", "-l", "origin/main"]);
  const buckets = new Map();
  const add = (k, bytes) => {
    const cur = buckets.get(k) || { name: k, files: 0, bytes: 0 };
    cur.files += 1;
    cur.bytes += bytes;
    buckets.set(k, cur);
  };
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\d+\s+blob\s+[0-9a-f]+\s+(\d+)\t(.+)$/);
    if (!m) continue;
    const bytes = Number(m[1]);
    const p = m[2];
    if (p.startsWith("test/fixtures/")) add("test/fixtures/ (JSON test fixtures)", bytes);
    else if (p.startsWith("site/")) add("site/ (committed generated output)", bytes);
    else if (p.startsWith("src/topic-problems/")) add("src/topic-problems/ (problem JSON)", bytes);
    else if (p.startsWith("src/explainers/")) add("src/explainers/ (data & specs)", bytes);
    else if (p.startsWith("src/topic-problem-")) add("src/topic-problem-*.mjs (modules)", bytes);
    else if (p.startsWith("src/versions/")) add("src/versions/ (frozen v1 cards)", bytes);
    else if (p.startsWith("vendor/")) add("vendor/", bytes);
    else if (p.startsWith("docs/")) add("docs/", bytes);
    else if (p.startsWith("test/")) add("test/ (suites & support)", bytes);
    else if (p.startsWith("src/")) add("src/ (cards, client, render, build)", bytes);
    else add("scripts/ & root config", bytes);
  }
  return [...buckets.values()]
    .map((b) => ({ ...b, mb: Number((b.bytes / 1048576).toFixed(2)) }))
    .sort((a, b) => b.bytes - a.bytes);
}

function readLatestGateSummary() {
  const candidates = [];
  try {
    for (const entry of fs.readdirSync(DECK_DIR)) {
      if (!entry.startsWith("im67-")) continue;
      const gatesDir = path.join(DECK_DIR, entry, "output", "gates");
      if (!fs.existsSync(gatesDir)) continue;
      for (const runDir of fs.readdirSync(gatesDir)) {
        const sumPath = path.join(gatesDir, runDir, "summary.json");
        if (fs.existsSync(sumPath)) {
          const stat = fs.statSync(sumPath);
          candidates.push({ sumPath, mtimeMs: stat.mtimeMs });
        }
      }
    }
  } catch {
    return null;
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const c of candidates.slice(0, 5)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(c.sumPath, "utf8"));
      if (Array.isArray(parsed.results) && parsed.results.length >= 6) {
        return {
          stages: parsed.results.map((r) => ({
            name: r.name,
            seconds: r.seconds,
            minutes: Number((r.seconds / 60).toFixed(1)),
            passed: Boolean(r.passed),
            checked: r.checked ?? null,
            unit: r.unit ?? null,
          })),
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function stampHtml(html, version, updatedAtCST) {
  let out = html;
  out = out.replace(
    /<title>[^<]*<\/title>/,
    `<title>What Is Holding Us Back (v${version}) — interesting-math-67</title>`
  );
  out = out.replace(
    /<h1>What Is Holding Us Back(?:\s*<span class="ver-pill">[^<]*<\/span>)?<\/h1>/,
    `<h1>What Is Holding Us Back <span class="ver-pill">v${version}</span></h1>`
  );
  out = out.replace(
    /<strong id="page-version">[^<]*<\/strong>/,
    `<strong id="page-version">v${version}</strong>`
  );
  out = out.replace(
    /<strong id="generated-at">[^<]*<\/strong>/,
    `<strong id="generated-at">${updatedAtCST}</strong>`
  );
  return out;
}

function main() {
  const nowCST = formatCST(new Date());
  const note = parseNoteArg(process.argv.slice(2));
  const versionsData = readVersions(VERSIONS_PATH);

  // Archive current live version before overwriting
  const currentEntry = versionsData.versions.find((v) => v.version === versionsData.latest);
  if (currentEntry) {
    const archived = archiveCurrentPage({
      sectionDir: SECTION_DIR,
      versionEntry: currentEntry,
      extraDataPath: OUT_PATH,
      extraDataFilename: "holding-back.json",
      dataUrlFrom: "../data/holding-back.json",
      dataUrlTo: "./holding-back.json",
    });
    if (archived) {
      console.log(`Archived holding-back v${currentEntry.version} -> holding-back/archive/v${currentEntry.version}/`);
    }
  }

  const nextVersion = (versionsData.latest || 0) + 1;
  const buckets = measureRepoBuckets();
  const totalBytes = buckets.reduce((acc, b) => acc + b.bytes, 0);
  const totalFiles = buckets.reduce((acc, b) => acc + b.files, 0);
  const gateSample = readLatestGateSummary();

  const mainHeadSha = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "rev-parse",
    "--short",
    "origin/main",
  ]).trim();

  const findBucket = (prefix) => buckets.find((b) => b.name.startsWith(prefix));
  const fixtures = findBucket("test/fixtures/");
  const site = findBucket("site/");
  const topicMods = findBucket("src/topic-problem-");
  const topicJson = findBucket("src/topic-problems/");
  const versions = findBucket("src/versions/");

  const stageSec = (name) => gateSample?.stages.find((s) => s.name === name)?.seconds ?? null;
  const contrastMin = stageSec("contrast") ? (stageSec("contrast") / 60).toFixed(1) : "27.3";
  const offlineMin = stageSec("smoke-offline") ? (stageSec("smoke-offline") / 60).toFixed(1) : "18.6";
  const checkMin = stageSec("check") ? (stageSec("check") / 60).toFixed(1) : "15.3";

  const items = [
    {
      rank: 1,
      title: "Running the full 4,562-explainer browser gate on non-explainer tool PRs",
      introduced: "2026-11-29 (Diff-aware gates decision: 'Any other path makes a full run')",
      pr: "#453 (fix open)",
      hurts: ["Goal 1: 100× faster"],
      how: "Scripts, tests, lint, and docs PRs change zero explainer pages yet still pay ~95 minutes in the single machine-wide gate slot.",
      evidence: "~95 of ~130 full gate minutes (73% of runtime); 4,562 explainers × 2 views; ~22 hours saved across 14 queued Claude PRs.",
      source: "im67-rewrite-tools/proposal-explainer-gate-scope.md",
      verdict: "simplify",
      needsJack: false,
      jackNote: "Already approved by Jack on 2026-12-11 05:43 CST (#453 open).",
      blastRadius: "Low — skips only when site/, src/, vendor/, verifier, and browser scripts are byte-identical to origin/main; --all unchanged.",
      proof: "Unit test in #453 proves a single changed byte forces a full explainer run and verifies the verifier imports nothing outside the checked list.",
      owner: "claude",
    },
    {
      rank: 2,
      title: "Full 5,969-file offline download & 400-page sweep in smoke-offline on every PR",
      introduced: "Offline smoke suite (#196 / #200, expanded with site growth)",
      pr: "#196, #200",
      hurts: ["Goal 1: 100× faster"],
      how: "Every full gate run downloads and caches all 5,969 site files and opens all 400 card and solution pages in Playwright, even when offline/worker/card code did not change.",
      evidence: `${offlineMin} min (${stageSec("smoke-offline") ?? 1114}s; up to 23.4 min / 1404s in prior run) per gate run; 5,969 offline files + 400 pages.`,
      source: "output/gates/*/summary.json (2026-12-11)",
      verdict: "simplify",
      needsJack: false,
      blastRadius: "Low–Medium — keep full 5,969-file sweep for --all and offline/worker/build PRs; run sampled card set + manifest contract on ordinary PRs.",
      proof: "test/offline.test.mjs + test/offline-smoke-state.test.mjs + differential run confirming identical failure detection on worker/cache mutations.",
      owner: "claude (Backlog 5)",
    },
    {
      rank: 3,
      title: "Running 69,885-element + 24,696-backdrop contrast scan on non-CSS/non-HTML PRs",
      introduced: "Contrast gate (stabilized in #392, 2026-12-08)",
      pr: "#392",
      hurts: ["Goal 1: 100× faster"],
      how: "Measures 69,885 WCAG AA contrast pairs plus 24,696 backdrop samples even on pure script, test, or doc PRs whose HTML and CSS are byte-identical to origin/main.",
      evidence: `${contrastMin} min (${stageSec("contrast") ?? 1636}s) per full gate run — the single slowest non-explainer stage.`,
      source: "output/gates/*/summary.json (2026-12-11)",
      verdict: "simplify",
      needsJack: false,
      blastRadius: "Low — if built HTML, CSS, tokens.json, and contrast script are byte-identical to origin/main, computed contrast cannot change.",
      proof: "Same byte-identity proof pattern as #453; --all and --themes still force full contrast runs.",
      owner: "claude",
    },
    {
      rank: 4,
      title: "534.76 MB of committed JSON test fixtures in test/fixtures/",
      introduced: "SAT and ML deep-test fixture generation waves (pre-Dec 2026)",
      pr: "Historical SAT/ML suites (25 deep tests)",
      hurts: ["Goal 1: 100× faster", "Goal 2: Delete half the codebase"],
      how: "Over half a gigabyte of static JSON fixtures bloats git clones/worktrees, slows check (deep suites take ~9 min), and dominates physical line counts.",
      evidence: `${fixtures ? `${fixtures.files} files, ${fixtures.mb} MB` : "98 files, 534.76 MB"} (18,216,659 physical lines; ~80% of repo bytes); test:deep runtime 529.97s (~8.8 min); full check ${checkMin} min.`,
      source: "git ls-tree origin/main & docs/reachability-prune-report.md",
      verdict: "delete",
      needsJack: false,
      blastRadius: "Medium — affects 25 deep SAT/ML test suites; zero impact on published site/ output.",
      proof: "Replace giant snapshots with compact seeded generators + boundary fixtures; verify via npm run differential and identical assertion coverage.",
      owner: "codex",
    },
    {
      rank: 5,
      title: "Mandatory src/whats-new.mjs entry on internal, test, and refactor PRs",
      introduced: "2026-12-04 (#342 What's New page & gate)",
      pr: "#342",
      hurts: ["Goal 1: 100× faster", "Parallel worker throughput"],
      how: "Every single PR — including pure test audits and internal refactors — must prepend to src/whats-new.mjs, guaranteeing merge conflicts across 50+ queued PRs and changing site/whats-new.html + site/sw.js on every merge.",
      evidence: "100% of PRs touch src/whats-new.mjs, site/whats-new.html, and site/sw.js; exact merge-conflict rework hours unknown (unmeasured).",
      source: "claims.md:28, CLAUDE.md, scripts/gate-whats-new.mjs",
      verdict: "simplify",
      needsJack: true,
      jackNote: "User-visible policy: should internal/test PRs skip What's New, or keep learner-facing notes only for product/content PRs?",
      blastRadius: "Low — update scripts/gate-whats-new.mjs and test/whats-new.test.mjs; existing release history stays intact.",
      proof: "Unit tests on gate-whats-new.mjs verifying product/content diffs still require a What's New entry.",
      owner: "Jack (policy) → claude",
    },
    {
      rank: 6,
      title: "Committing 6,006 generated site/ files (57.11 MB) into git & rebuilding on every commit hook",
      introduced: "Foundational static-site workflow (node build.mjs -> commit site/)",
      pr: "Initial repo architecture",
      hurts: ["Goal 1: 100× faster", "Goal 2: Delete half the codebase"],
      how: "Every commit hook runs a full site build (~8.7–15.5s), every PR carries generated HTML/sw.js diffs that conflict whenever main moves, and check-generated re-verifies all 6,006 files.",
      evidence: `${site ? `${site.files} files, ${site.mb} MB` : "6,006 files, 57.11 MB"} committed in site/; build takes 8.7s–15.5s per commit hook.`,
      source: "git ls-tree origin/main, package.json, docs/goal2-prune-report.md",
      verdict: "simplify",
      needsJack: true,
      jackNote: "Deployment workflow change: moving site/ out of git (build at deploy/test time) changes how the deploy bot publishes.",
      blastRadius: "High — touches deploy pipeline, check-generated.mjs, live-smoke, and docs/deploy.md.",
      proof: "Verify deterministic build SHA-256 manifest + deploy preview smoke before removing site/ from git tracking.",
      owner: "Jack (deploy decision) → claude",
    },
    {
      rank: 7,
      title: "576 topic-problem-*.mjs modules (9.02 MB) with 8.65% code duplication & batch naming",
      introduced: "Iterative SAT/ML/probstat/discrete problem generation waves",
      pr: "Ongoing (#367, #376, #399, #448)",
      hurts: ["Goal 2: Delete half the codebase", "Goal 3: Property tests"],
      how: "Repeated SAT graph packing, preflight/proofBound validators, and batch-named files (first20/final/layouts) inflate authored code and multiply test harnesses.",
      evidence: `${topicMods ? `${topicMods.files} modules (${topicMods.mb} MB)` : "576 modules (9.02 MB)"} + ${topicJson ? `${topicJson.files} JSON files (${topicJson.mb} MB)` : "8,295 JSON files"}; clone scan: 5,302 duplicated lines of 61,326 (8.65%); Codex staged ~661 net lines of exact cuts.`,
      source: "git ls-tree origin/main, docs/reachability-prune-report.md, claims.md",
      verdict: "simplify",
      needsJack: false,
      blastRadius: "Medium — behavior-preserving refactors only; must not alter published exercise text or layouts.",
      proof: "Byte-identical check-generated.mjs (all 6,006 site files unchanged) + full SAT/ML deep suites.",
      owner: "codex (pruning) + claude (renames)",
    },
    {
      rank: 8,
      title: "Legacy redirect pages (decks/, problems/, solutions/) & 200 frozen src/versions/ snapshots",
      introduced: "2026-09-27 standing decisions (random encounters & permanent card versions)",
      pr: "intent/decisions.md (2026-09-27)",
      hurts: ["Goal 2: Delete half the codebase", "Goal 4: Implicit invariants"],
      how: "Adds 200 frozen version files plus 6 legacy deck forwards and old problem/solution forwards, requiring special-case exclusions in sitemap, go-further, and offline cache rules.",
      evidence: `${versions ? `${versions.files} files (${versions.mb} MB)` : "200 files (1.48 MB)"} in src/versions/ + 6 legacy decks/<id>.html forwards; exact live traffic to legacy URLs is unknown (no server analytics).`,
      source: "git ls-tree origin/main, intent/decisions.md, docs/sitemap.md",
      verdict: "delete",
      needsJack: true,
      jackNote: "User-visible URL compatibility: confirm whether old pre-Oct 2026 deck/problem links or frozen v1 pages still need to stay live.",
      blastRadius: "Medium — breaks old external bookmarks if any exist; zero impact on current learners using card/ paths.",
      proof: "Update sitemap.test.mjs, site.test.mjs, go-further.test.mjs, and offline.test.mjs after Jack approves.",
      owner: "Jack (product decision) → codex",
    },
    {
      rank: 9,
      title: "5 custom WebGL 3D animated backdrops (src/bg3d/*.frag) & backdrop test surface",
      introduced: "Animated scene backdrops feature (pre-Dec 2026)",
      pr: "Historical UI feature (G23 fix in #441)",
      hurts: ["Goal 1: 100× faster", "Goal 4: Implicit invariants"],
      how: "Adds 24,696 extra backdrop contrast checks per run, dedicated offline-backdrop smoke paths, and client query/teardown edge cases (G23 whitespace bg3d-time bug).",
      evidence: "7 files in src/bg3d/ (0.03 MB) + 24,696 backdrop contrast measurements per run; isolated smoke-offline time for backdrops alone is unknown (unmeasured separately).",
      source: "output/gates/*/summary.json & invariants-candidates.md (G23)",
      verdict: "simplify",
      needsJack: true,
      jackNote: "User-visible visual feature: keep if learners love the 3D shaders (just scope contrast checks), or simplify to static CSS/SVG scenes.",
      blastRadius: "Medium — changes visual backdrops in Settings; requires Jack's product call.",
      proof: "If simplified/removed, verify via contrast, verify, verify-phone, and offline smoke.",
      owner: "Jack (product decision)",
    },
    {
      rank: 10,
      title: "Fragmented localStorage multi-tab writes without a single atomic compare-and-merge store",
      introduced: "Early client progress/gold/hearts architecture (partially centralized in #390)",
      pr: "#353, #357, #385, #390, #409, #411, #414",
      hurts: ["Goal 4: Implicit invariants", "Goal 3: Property tests"],
      how: "Separate read-modify-write paths across progress, gold, hearts, and peek flags repeatedly cause two-tab lost updates and backup-corruption counterexamples.",
      evidence: "Root cause of at least 6 reproduced bugs/counterexamples: A1 (#385), A2/A3 (#357), A4 (#353), G1 (#409), G2 (#411), G3 (#414), plus B1.",
      source: "invariants-candidates.md (Sections A, B, G) & merged PRs",
      verdict: "simplify",
      needsJack: false,
      blastRadius: "High — core client state (progress.js, shop.js, play.js); must preserve missing-pieces:* storage key contracts per CLAUDE.md.",
      proof: "Exhaustive two-tab model checks (two-tab-model.test.mjs, tabs.test.mjs) + progress-recovery.test.mjs + full browser gates.",
      owner: "claude + neon",
    },
    {
      rank: 11,
      title: "No-comments lint rule (local/no-comments)",
      introduced: "2026-12-05 (#347)",
      pr: "#347, #427",
      hurts: ["Minor authoring friction (no measurable harm to the 4 goals)"],
      how: "Forbids code comments outside shebangs and vendor/, pushing rationale into tests and docs. Adds zero production runtime cost.",
      evidence: "Lint check runs in seconds as part of npm run lint; exact authoring overhead unknown.",
      source: "claims.md:51, package.json",
      verdict: "keep",
      needsJack: false,
      blastRadius: "None — keeping as-is.",
      proof: "Already enforced by scripts/lint-comments.mjs; keeps code self-documenting.",
      owner: "claude",
    },
    {
      rank: 12,
      title: "Machine-wide single gate lock (#387) & local-only verification (no paid CI)",
      introduced: "2026-12-08 (#387) & confirmed by Jack 2026-12-11 06:37 CST",
      pr: "#387",
      hurts: ["Serializes PR merges (50+ PRs queued)"],
      how: "Only one full gate run executes at a time on the 8-core Mini, creating a queue — but parallel heavy runs caused load average 74 and 24× 90s timeouts on #403.",
      evidence: "Parallel check + gate hit load 74 and failed 24 explainers (claims.md:586); serial #403 passed in 81 min; $0 CI spend.",
      source: "claims.md:586, 626; Jack decision 2026-12-11",
      verdict: "keep",
      needsJack: false,
      blastRadius: "None — keep the lock and solve queue throughput by cutting per-PR gate time (items #1–#4).",
      proof: "Already proven by #403 passing cleanly once run serially.",
      owner: "claude",
    },
    {
      rank: 13,
      title: "Zero runtime npm dependencies (6 devDependencies only)",
      introduced: "Foundational policy (only TypeScript added in #408)",
      pr: "#408",
      hurts: ["None — actively helps Goals 1, 2, and 4"],
      how: "Avoids bundle bloat, dependency churn, and third-party runtime bugs.",
      evidence: "0 runtime dependencies, 6 actively used devDependencies (eslint, @eslint/js, globals, prettier, stylelint, typescript).",
      source: "package.json (origin/main)",
      verdict: "keep",
      needsJack: false,
      blastRadius: "None — keep as-is.",
      proof: "Verified in Codex backlog 2 audit (claims.md:571).",
      owner: "all",
    },
  ];

  const latestVotes = readLatestVotes();
  for (const item of items) {
    const v = latestVotes?.byRank.get(item.rank);
    if (v && v.choice) {
      item.jackVote = v.choice;
      item.jackPriority = v.priority;
      if (v.choice === "Delete" || v.choice === "Simplify") {
        item.needsJack = false;
        item.jackNote = `Approved by Jack (${latestVotes.submittedAtCST}): ${v.choice}${v.priority ? ` (P${v.priority})` : ""} — claimed in claims.md for ${item.owner}.`;
      } else if (v.choice === "Keep") {
        item.needsJack = false;
        item.jackNote = `Kept by Jack (${latestVotes.submittedAtCST}) — dropped from removal list.`;
      }
    }
  }

  const payload = {
    version: nextVersion,
    generatedAtCST: nowCST,
    votesAppliedAtCST: latestVotes?.submittedAtCST || null,
    repo: REPO,
    repoUrl: `https://github.com/${REPO}`,
    mainHeadSha: mainHeadSha || "unknown",
    summary: {
      totalItems: items.length,
      topTenCount: 10,
      deleteOrSimplify: items.filter((i) => (i.jackVote ? i.jackVote === "Delete" || i.jackVote === "Simplify" : i.verdict === "delete" || i.verdict === "simplify")).length,
      keepWithReason: items.filter((i) => (i.jackVote ? i.jackVote === "Keep" : i.verdict === "keep")).length,
      needsJackCount: items.filter((i) => i.needsJack).length,
      repoTotalMB: Number((totalBytes / 1048576).toFixed(2)),
      repoTotalFiles: totalFiles,
    },
    repoBuckets: buckets,
    gateStages: gateSample ? gateSample.stages : [],
    items,
  };

  const jsonString = JSON.stringify(payload, null, 2) + "\n";
  assertPublicSafe(jsonString, "data/holding-back.json");
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, jsonString, "utf8");

  if (fs.existsSync(INDEX_PATH)) {
    const html = fs.readFileSync(INDEX_PATH, "utf8");
    const stamped = stampHtml(html, nextVersion, nowCST);
    assertPublicSafe(stamped, "holding-back/index.html");
    fs.writeFileSync(INDEX_PATH, stamped, "utf8");
  }

  versionsData.section = "holding-back";
  versionsData.latest = nextVersion;
  versionsData.versions.push({
    version: nextVersion,
    updatedAtCST: nowCST,
    note,
  });
  writeVersions(VERSIONS_PATH, versionsData);

  writeArchiveIndex({
    sectionDir: SECTION_DIR,
    sectionTitle: "What Is Holding Us Back",
    sectionSubtitle: "Every published version of the decision & feature friction audit, preserved for historical walkback.",
    versionsData,
  });

  console.log(
    `Generated holding-back v${nextVersion} (${nowCST}): ${payload.summary.totalItems} items (${payload.summary.deleteOrSimplify} delete/simplify, ${payload.summary.needsJackCount} flagged for Jack, repo ${payload.summary.repoTotalMB} MB).`
  );
}

main();
