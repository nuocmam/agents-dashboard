#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const REPO = process.env.TARGET_REPO || "nuocmam/interesting-math-67";
const DECK_DIR = process.env.DECK_DIR || path.join(os.homedir(), "deck.grok.me");
const GIT_REPO_DIR = process.env.TARGET_GIT_DIR || path.join(DECK_DIR, "interesting-math-67");
const CLAIMS_PATH = path.join(DECK_DIR, "im67-rewrite-tools", "claims.md");
const INVARIANTS_PATH = path.join(DECK_DIR, "im67-rewrite-tools", "invariants-candidates.md");
const UID = typeof process.getuid === "function" ? process.getuid() : 501;
const NEON_SOCKET = process.env.NEON_TMUX_SOCKET || `/private/tmp/tmux-${UID}/neon`;
const OUT_PATH = path.join(ROOT_DIR, "data", "dashboard.json");

function runReadOnly(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15000,
    });
  } catch {
    return "";
  }
}

function formatCST(dateInput) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).formatToParts(date);

  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get("minute")} ${get("timeZoneName")}`;
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function parseClaims(claimsText) {
  const entries = [];
  for (const rawLine of claimsText.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.includes("|")) continue;
    const cols = line.split("|").map((c) => c.trim());
    if (cols.length < 3) continue;
    entries.push({
      kind: cols[0].toLowerCase(),
      text: cols[1] || "",
      branch: cols[2] || "",
      time: cols[3] || "",
    });
  }
  return entries;
}

function attributePR(pr, claims) {
  const branch = (pr.headRefName || "").toLowerCase();
  const title = (pr.title || "").toLowerCase();

  if (branch.startsWith("neon/") || title.includes("goal 4 g")) return "neon";
  if (branch.startsWith("codex/")) return "codex";

  const claudePrefixes = [
    "phase2-",
    "card-checks",
    "hermetic-browser",
    "prettier",
    "live-smoke",
    "contrast-speed",
    "differential",
    "client-lint",
    "pinned-toolchain",
    "merge-script",
    "gate-lock",
    "explainers-speed",
    "goal4-notes",
    "discrete-",
    "card-prereqs",
    "card-practice",
  ];
  if (claudePrefixes.some((p) => branch.startsWith(p))) return "claude";

  // Fallback: check claims.md for branch mention
  for (let i = claims.length - 1; i >= 0; i--) {
    const c = claims[i];
    if (c.branch && c.branch.toLowerCase().includes(branch)) {
      if (c.kind === "claude" || c.text.toLowerCase().startsWith("claude")) return "claude";
      if (c.kind === "codex" || c.text.toLowerCase().startsWith("codex")) return "codex";
      if (c.kind === "neon" || c.text.toLowerCase().startsWith("neon")) return "neon";
    }
  }

  return "other";
}

function summarizeChecks(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) {
    return { label: "Local gates only", state: "none" };
  }
  const states = rollup.map((c) => (c.conclusion || c.status || "").toUpperCase());
  if (states.some((s) => ["FAILURE", "TIMED_OUT", "CANCELLED", "ERROR"].includes(s))) {
    return { label: "Checks failing", state: "fail" };
  }
  if (states.some((s) => ["IN_PROGRESS", "QUEUED", "PENDING"].includes(s))) {
    return { label: "Checks running", state: "pending" };
  }
  return { label: `${rollup.length} check(s) passed`, state: "pass" };
}

function parseInvariantsSectionG(invariantsText) {
  const items = [];
  const lines = invariantsText.split("\n");
  let inSectionG = false;
  for (const line of lines) {
    if (line.startsWith("## G.")) {
      inSectionG = true;
      continue;
    }
    if (inSectionG && line.startsWith("## ")) break;
    if (!inSectionG || !line.startsWith("| G")) continue;

    const cols = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cols.length < 4) continue;

    const [id, candidateRaw, settleRaw, riskRaw] = cols;
    const prMatch = settleRaw.match(/#(\d+)/);
    const prNumber = prMatch ? Number(prMatch[1]) : null;
    const isProven = settleRaw.toLowerCase().includes("proven exhaustively");
    const isFixed = settleRaw.toLowerCase().includes("fixed in draft pr");
    const shortTitle = candidateRaw.split(":")[0].trim();
    const risk = riskRaw.toLowerCase().includes("high") ? "High" : "Medium";

    items.push({
      id,
      title: shortTitle,
      status: isProven ? "Proven (Draft PR)" : isFixed ? "Counterexample Fixed (Draft PR)" : "In Progress",
      risk,
      prNumber,
    });
  }
  return items;
}

function detectGateLock(claims, openPRs) {
  let active = null;
  for (const c of claims) {
    const tookMatch = c.text.match(/^gates:\s+(\S+)\s+@\s+([0-9a-f]+)\s+took the gate slot/i);
    if (tookMatch) {
      active = {
        branch: tookMatch[1],
        commit: tookMatch[2],
        sinceCST: c.time || "Unknown",
      };
      continue;
    }
    const releasedMatch = c.text.match(/^gates:\s+(\S+)\s+@\s+([0-9a-f]+)\s+released the gate slot/i);
    if (releasedMatch && active && active.branch === releasedMatch[1]) {
      active = null;
    }
  }

  if (!active) return null;
  const matchedPR = openPRs.find((p) => p.headRefName === active.branch);
  return {
    agent: matchedPR ? matchedPR.agent : attributePR({ headRefName: active.branch, title: "" }, claims),
    prNumber: matchedPR ? matchedPR.number : null,
    prTitle: matchedPR ? matchedPR.title : active.branch,
    prUrl: matchedPR ? matchedPR.url : null,
    branch: active.branch,
    commit: active.commit,
    sinceCST: active.sinceCST,
  };
}

function captureTmuxSummary(agent, openPRs, activeGate) {
  const args =
    agent === "neon"
      ? ["-S", NEON_SOCKET, "capture-pane", "-p", "-t", "neon", "-S", "-80"]
      : ["capture-pane", "-p", "-t", agent, "-S", "-80"];
  const raw = runReadOnly("tmux", args);
  const lower = raw.toLowerCase();

  if (!raw.trim()) {
    return {
      sessionActive: false,
      stateLabel: "Session unreachable",
      stateTone: "neutral",
      currentTask: "Tmux session could not be inspected during the last refresh.",
      gateStage: null,
    };
  }

  if (agent === "codex") {
    if (lower.includes("npm run gates") || lower.includes("contrast-check") || (activeGate && activeGate.agent === "codex")) {
      let stage = "Full gate suite running";
      if (lower.includes("verify-explainers") || lower.includes("explainers")) stage = "Running explainers gate";
      else if (lower.includes("verify-phone")) stage = "Running mobile verification gate";
      else if (lower.includes("contrast-check") || lower.includes("contrast check")) stage = "Running contrast check gate (check, smoke, live-smoke & offline-smoke passed)";
      else if (lower.includes("offline-smoke") || lower.includes("offline smoke")) stage = "Running offline smoke gate";

      const elapsedMatch = raw.match(/background terminal\s+\(([^•)]+)/i);
      const elapsedNote = elapsedMatch ? ` (${elapsedMatch[1].trim()} elapsed)` : "";
      const prRef = activeGate?.prNumber ? `PR #${activeGate.prNumber}` : "active PR";

      return {
        sessionActive: true,
        stateLabel: "Running Full Gates",
        stateTone: "active",
        currentTask: `Holding the exclusive gate slot for ${prRef} (Phase 2 R1 local browser problem report). ${stage}${elapsedNote}.`,
        gateStage: stage,
      };
    }
    return {
      sessionActive: true,
      stateLabel: "Active / Idle",
      stateTone: "idle",
      currentTask: "Monitoring open PRs and waiting for the next Goal 3 or Phase 2 task.",
      gateStage: null,
    };
  }

  if (agent === "claude") {
    const claudeOpen = openPRs.filter((p) => p.agent === "claude");
    if (lower.includes("waiting for #405 to merge") || lower.includes("background watch") || lower.includes("2 shells")) {
      return {
        sessionActive: true,
        stateLabel: "Watching Gate Slot",
        stateTone: "waiting",
        currentTask: `Finished Phase 2 L5 (PR #413, gate-history tool). Idle with a background watcher waiting for Codex's #405 to merge before gating ${claudeOpen.length} queued PRs one at a time.`,
        gateStage: null,
      };
    }
    if (activeGate && activeGate.agent === "claude") {
      return {
        sessionActive: true,
        stateLabel: "Running Full Gates",
        stateTone: "active",
        currentTask: `Holding the exclusive gate slot for PR #${activeGate.prNumber} (${activeGate.prTitle}).`,
        gateStage: "Full gate suite running",
      };
    }
    return {
      sessionActive: true,
      stateLabel: "Active",
      stateTone: "idle",
      currentTask: `Managing ${claudeOpen.length} open Phase 2 & Phase 3 PRs queued for full gates.`,
      gateStage: null,
    };
  }

  if (agent === "neon") {
    const neonOpen = openPRs.filter((p) => p.agent === "neon");
    if (lower.includes("standing by") || lower.includes("g7 is complete")) {
      return {
        sessionActive: true,
        stateLabel: "Standing By",
        stateTone: "waiting",
        currentTask: `Completed Goal 4 invariants G1–G7 (${neonOpen.length} locally verified draft PRs queued behind Codex and Claude). Standing by for G8 or gate-slot go-ahead.`,
        gateStage: null,
      };
    }
    if (activeGate && activeGate.agent === "neon") {
      return {
        sessionActive: true,
        stateLabel: "Running Full Gates",
        stateTone: "active",
        currentTask: `Holding the exclusive gate slot for PR #${activeGate.prNumber} (${activeGate.prTitle}).`,
        gateStage: "Full gate suite running",
      };
    }
    return {
      sessionActive: true,
      stateLabel: "Active",
      stateTone: "idle",
      currentTask: `Working on Goal 4 invariants with ${neonOpen.length} open draft PRs queued for full gates.`,
      gateStage: null,
    };
  }

  return {
    sessionActive: true,
    stateLabel: "Active",
    stateTone: "neutral",
    currentTask: "Active in tmux session.",
    gateStage: null,
  };
}

function buildGateQueue(openPRs, activeGate, claims) {
  const queue = [];
  const seen = new Set();

  const pushItem = (pr, role, statusText) => {
    if (!pr || seen.has(pr.number)) return;
    seen.add(pr.number);
    queue.push({
      position: queue.length + 1,
      prNumber: pr.number,
      title: pr.title,
      branch: pr.headRefName,
      agent: pr.agent,
      isDraft: pr.isDraft,
      url: pr.url,
      role,
      statusText,
    });
  };

  // 1. Active gate slot holder
  if (activeGate && activeGate.prNumber) {
    const activePR = openPRs.find((p) => p.number === activeGate.prNumber);
    pushItem(activePR, "active", `Holding slot since ${activeGate.sinceCST}`);
  }

  // 2. Claude's declared gate order from claims.md (fallback to ascending open claude PRs)
  let claudeOrder = [];
  for (let i = claims.length - 1; i >= 0; i--) {
    const m = claims[i].text.match(/Claude's gate order[^:]*:\s*([^.]+)/i);
    if (m) {
      claudeOrder = [...m[1].matchAll(/#(\d+)/g)].map((x) => Number(x[1]));
      break;
    }
  }
  const claudePRs = openPRs.filter((p) => p.agent === "claude");
  for (const num of claudeOrder) {
    const pr = claudePRs.find((p) => p.number === num);
    pushItem(pr, "queued", "Queued (Claude batch — sync main before gates)");
  }
  for (const pr of claudePRs.sort((a, b) => a.number - b.number)) {
    pushItem(pr, "queued", "Queued (Claude)");
  }

  // 3. Neon's Goal 4 invariant queue in ascending PR order
  const neonPRs = openPRs.filter((p) => p.agent === "neon").sort((a, b) => a.number - b.number);
  for (const pr of neonPRs) {
    pushItem(pr, "queued", "Queued (Neon Goal 4 — local check & lint passed)");
  }

  // 4. Any remaining active Codex PRs (excluding superseded #386)
  const codexPRs = openPRs
    .filter((p) => p.agent === "codex" && p.number !== 386)
    .sort((a, b) => a.number - b.number);
  for (const pr of codexPRs) {
    pushItem(pr, "queued", "Queued (Codex)");
  }

  return queue;
}

function getClaimedItems(agent, openPRs, invariantsG) {
  if (agent === "codex") {
    return [
      {
        id: "Phase 2 R1",
        summary: "Local browser error log and Settings problem report UI (no network sending or scheduling)",
        prNumber: 405,
        status: "Full gates running",
      },
      {
        id: "Goal 3 Audit",
        summary: "Fixed-bug property coverage audit through PR #401",
        prNumber: 404,
        status: "Merged 2026-12-10 20:40 CST",
      },
      {
        id: "Draft #386",
        summary: "Earlier Goal 3 audit through #385 (superseded by merged #398; noted as closable)",
        prNumber: 386,
        status: "Superseded",
      },
    ];
  }

  if (agent === "claude") {
    const items = [
      { id: "Phase 2 L3", summary: "Fast feedback: test:changed, pre-push hook, and gates --bail", prNumber: 403 },
      { id: "Phase 3 T1 (1)", summary: "Computer-search answer verification modules (batch 1, 5 cards)", prNumber: 406 },
      { id: "Phase 3 T1 (2–3)", summary: "Computer-search answer verification modules (batches 2–3, 18 cards)", prNumber: 407 },
      { id: "Phase 2 T4", summary: "Built-in coverage table (npm run coverage) and mutation tool (npm run mutate)", prNumber: 412 },
      { id: "Phase 2 L5", summary: "Gate history & flaky-gate detector from claims.md lock notes (npm run gate-history)", prNumber: 413 },
    ];
    return items.map((item) => {
      const open = openPRs.find((p) => p.number === item.prNumber);
      return {
        ...item,
        status: open ? "Open — queued for gates" : "Merged / closed",
      };
    });
  }

  if (agent === "neon") {
    return invariantsG.map((inv) => ({
      id: `Goal 4 ${inv.id}`,
      summary: inv.title,
      prNumber: inv.prNumber,
      status: inv.status,
      risk: inv.risk,
    }));
  }

  return [];
}

function summarizePRBody(body, title) {
  if (!body || !body.trim()) {
    return {
      explanation: title || "Merged pull request.",
      highlights: [],
    };
  }

  // Normalize literal "\n" sequences (e.g., PR #399) and CRLF
  const normalized = body.replace(/\r\n/g, "\n").replace(/\\n/g, "\n");

  // Drop fenced code blocks and stop at verification/test/footer sections
  const withoutCode = normalized.replace(/```[\s\S]*?```/g, "");
  const stopPatterns = [
    /^##\s*(verification|tests?|test plan|gates?|checks?)\b/im,
    /^verification:/im,
    /🤖\s*generated with/i,
  ];
  let section = withoutCode;
  for (const re of stopPatterns) {
    const idx = section.search(re);
    if (idx !== -1) section = section.slice(0, idx);
  }

  // Clean lines and extract meaningful bullets/sentences
  const rawLines = section
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,6}\s*/.test(l));

  const cleanText = (str) =>
    str
      .replace(/https?:\/\/\S+/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\s+/g, " ")
      .trim();

  const highlights = [];
  for (const line of rawLines) {
    const cleaned = cleanText(line);
    if (!cleaned || cleaned.length < 12) continue;
    // Skip boilerplate ordering/approval lines if we have substantive bullets
    if (/^this pr is on top of\b/i.test(cleaned)) continue;
    highlights.push(cleaned.length > 260 ? cleaned.slice(0, 257).trimEnd() + "…" : cleaned);
    if (highlights.length >= 4) break;
  }

  const explanation =
    highlights.length > 0
      ? highlights[0]
      : title || "Merged pull request.";

  return {
    explanation,
    highlights: highlights.length > 1 ? highlights : [],
  };
}

function assertPublicSafe(jsonString) {
  const forbidden = [
    { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
    { name: "API key", re: /\b(?:sk-|AIza[0-9A-Za-z_-]{20,})\b/ },
    { name: "Email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
    { name: "Local macOS home path", re: /\/Users\/[A-Za-z0-9._-]+/ },
    { name: "Local tmux socket path", re: /\/private\/tmp\/tmux-/ },
    { name: "Private artifact link", re: /claude\.ai\/artifact\// },
  ];
  for (const rule of forbidden) {
    if (rule.re.test(jsonString)) {
      throw new Error(`Public safety check failed: detected ${rule.name} in generated dashboard data.`);
    }
  }
}

function main() {
  const openRaw = runReadOnly("gh", [
    "pr",
    "list",
    "--repo",
    REPO,
    "--state",
    "open",
    "--limit",
    "50",
    "--json",
    "number,title,headRefName,isDraft,createdAt,updatedAt,statusCheckRollup,url",
  ]);
  const mergedRaw = runReadOnly("gh", [
    "pr",
    "list",
    "--repo",
    REPO,
    "--state",
    "merged",
    "--limit",
    "30",
    "--json",
    "number,title,body,headRefName,mergedAt,url",
  ]);

  if (!openRaw || !mergedRaw) {
    throw new Error("Failed to query GitHub PRs via gh CLI.");
  }

  const claimsText = readTextSafe(CLAIMS_PATH);
  const invariantsText = readTextSafe(INVARIANTS_PATH);
  const claims = parseClaims(claimsText);
  const invariantsG = parseInvariantsSectionG(invariantsText);

  const openPRs = JSON.parse(openRaw)
    .map((pr) => ({
      number: pr.number,
      title: pr.title,
      headRefName: pr.headRefName,
      isDraft: Boolean(pr.isDraft),
      createdAtCST: formatCST(pr.createdAt),
      updatedAtCST: formatCST(pr.updatedAt),
      checks: summarizeChecks(pr.statusCheckRollup),
      url: pr.url,
      agent: attributePR(pr, claims),
      superseded: pr.number === 386,
    }))
    .sort((a, b) => b.number - a.number);

  const mergedPRs = JSON.parse(mergedRaw)
    .map((pr) => {
      const { explanation, highlights } = summarizePRBody(pr.body, pr.title);
      return {
        number: pr.number,
        title: pr.title,
        headRefName: pr.headRefName,
        mergedAt: pr.mergedAt,
        mergedAtCST: formatCST(pr.mergedAt),
        url: pr.url,
        agent: attributePR(pr, claims),
        explanation,
        highlights,
      };
    })
    .sort((a, b) => new Date(b.mergedAt).getTime() - new Date(a.mergedAt).getTime());

  // Read-only git log check for latest main commit hash and time
  const latestMainRaw = runReadOnly("git", [
    "-C",
    GIT_REPO_DIR,
    "log",
    "origin/main",
    "-n",
    "1",
    "--format=%h|%cI|%s",
  ]).trim();
  const [mainSha = "", mainIso = "", mainSubject = ""] = latestMainRaw.split("|");

  const activeGate = detectGateLock(claims, openPRs);
  const gateQueue = buildGateQueue(openPRs, activeGate, claims);

  const agentSpecs = [
    {
      id: "codex",
      name: "Codex",
      focus: "Goal 3 Fixed-Bug Properties, Phase 1/2 Reliability & Reachability",
      accent: "amber",
    },
    {
      id: "claude",
      name: "Claude",
      focus: "Phase 2 Feedback Loops, Phase 3 Card Checks & Gate Tooling",
      accent: "indigo",
    },
    {
      id: "neon",
      name: "Neon",
      focus: "Goal 4 Multi-Tab & Game-State Invariants (G1–G7)",
      accent: "emerald",
    },
  ];

  const agents = agentSpecs.map((spec) => {
    const live = captureTmuxSummary(spec.id, openPRs, activeGate);
    const agentOpen = openPRs.filter((p) => p.agent === spec.id);
    const agentMerged = mergedPRs.filter((p) => p.agent === spec.id).slice(0, 8);
    return {
      ...spec,
      status: live.stateLabel,
      statusTone: live.stateTone,
      sessionActive: live.sessionActive,
      currentTask: live.currentTask,
      claimedItems: getClaimedItems(spec.id, openPRs, invariantsG),
      openPRs: agentOpen,
      recentMerges: agentMerged,
    };
  });

  const otherOpenPRs = openPRs.filter((p) => p.agent === "other");
  const otherRecentMerges = mergedPRs.filter((p) => p.agent === "other").slice(0, 5);

  const now = new Date();
  const payload = {
    repo: REPO,
    repoUrl: `https://github.com/${REPO}`,
    lastUpdatedISO: now.toISOString(),
    lastUpdatedCST: formatCST(now),
    mainHead: mainSha
      ? {
          sha: mainSha,
          timeCST: formatCST(mainIso),
          subject: mainSubject,
        }
      : null,
    summary: {
      totalOpenPRs: openPRs.length,
      workerOpenPRs: openPRs.filter((p) => p.agent !== "other").length,
      queuedForGates: gateQueue.length,
      recentMergesTracked: mergedPRs.length,
      activeGateHolder: activeGate ? activeGate.agent : "free",
    },
    gateSlot: {
      held: Boolean(activeGate),
      active: activeGate
        ? {
            ...activeGate,
            stage: agents.find((a) => a.id === activeGate.agent)?.currentTask || null,
          }
        : null,
      queue: gateQueue,
    },
    agents,
    previousPRs: mergedPRs,
    invariantsG,
    otherPRs: {
      open: otherOpenPRs,
      recentMerges: otherRecentMerges,
    },
  };

  const jsonString = JSON.stringify(payload, null, 2) + "\n";
  assertPublicSafe(jsonString);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, jsonString, "utf8");
  console.log(`Wrote ${OUT_PATH} (${payload.lastUpdatedCST})`);
}

main();
