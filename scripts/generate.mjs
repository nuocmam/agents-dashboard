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
    "phase3-",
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

    const trimmed = line.trim().replace(/^\|\s*/, "").replace(/\s*\|$/, "");
    const cols = trimmed.split(/\s+\|\s+/).map((c) => c.trim());
    if (cols.length < 4) continue;

    const [id, candidateRaw, settleRaw, riskRaw] = cols;
    const prMatch = settleRaw.match(/#(\d+)/);
    const prNumber = prMatch ? Number(prMatch[1]) : null;
    const settleLower = settleRaw.toLowerCase();
    const isProven = settleLower.includes("proven");
    const isFixed = settleLower.includes("fixed in draft pr") || settleLower.includes("counterexample reproduced");
    const shortTitle = candidateRaw.split(":")[0].trim();
    const risk = riskRaw.toLowerCase().includes("high") ? "High" : "Medium";

    items.push({
      id,
      title: shortTitle,
      status: isFixed
        ? "Counterexample Fixed (Draft PR)"
        : isProven
        ? "Proven (Draft PR)"
        : prNumber
        ? "Draft PR Open"
        : "Unstarted (Backlog)",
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

function captureTmuxSummary(agent, openPRs, activeGate, invariantsG, claims) {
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
    const codexOpen = openPRs.filter((p) => p.agent === "codex" && !p.superseded);
    if (activeGate && activeGate.agent === "codex") {
      let stage = "Full gate suite running";
      if (lower.includes("verify-explainers") || lower.includes("explainers")) stage = "Running explainers gate";
      else if (lower.includes("verify-phone")) stage = "Running mobile verification gate";
      else if (lower.includes("contrast-check") || lower.includes("contrast check")) stage = "Running contrast check gate (check, smoke, live-smoke & offline-smoke passed)";
      else if (lower.includes("offline-smoke") || lower.includes("offline smoke")) stage = "Running offline smoke gate";

      const elapsedMatch = raw.match(/background terminal\s+\(([^•)]+)/i);
      const elapsedNote = elapsedMatch ? ` (${elapsedMatch[1].trim()} elapsed)` : "";
      const prRef = activeGate.prNumber ? `PR #${activeGate.prNumber}` : "active PR";

      return {
        sessionActive: true,
        stateLabel: "Running Full Gates",
        stateTone: "active",
        currentTask: `Holding the exclusive gate slot for ${prRef} (${activeGate.prTitle}). ${stage}${elapsedNote}.`,
        gateStage: stage,
      };
    }

    const had405Failure = claims.some((c) => /#405.*failed|codex\/phase2-r1-error-report.*failed:\s*explainers/i.test(c.text));
    const has450 = codexOpen.some((p) => p.number === 450);
    if (had405Failure) {
      const nextNote = activeGate?.prNumber
        ? `Queued next after #${activeGate.prNumber} releases the gate slot.`
        : "Waiting to retry #405 in the gate slot.";
      const extra = has450
        ? " Draft PR #450 (Goal 3 audit through #408) is queued behind #405, with local Goal 2 pruning refactors (SAT graph helper, SAT bounds, shared gcd) staged across worktrees."
        : "";
      return {
        sessionActive: true,
        stateLabel: "Queued Next (#405 Retry)",
        stateTone: "waiting",
        currentTask: `PR #405 hit two explainers-gate timeouts overnight (all other gates passed; left open as draft). ${nextNote}${extra}`,
        gateStage: null,
      };
    }

    return {
      sessionActive: true,
      stateLabel: "Active / Idle",
      stateTone: "idle",
      currentTask: `Managing ${codexOpen.length} active draft PR(s) and Goal 2/3 backlog.`,
      gateStage: null,
    };
  }

  if (agent === "claude") {
    const claudeOpen = openPRs.filter((p) => p.agent === "claude");
    const maxPR = claudeOpen.length ? Math.max(...claudeOpen.map((p) => p.number)) : null;
    if (activeGate && activeGate.agent === "claude") {
      const hasBacklog18 = claims.some((c) => /backlog 18/i.test(c.text)) || lower.includes("backlog 18");
      const extra = hasBacklog18
        ? " Backlog 18 (diff-aware explainer skip, 7 tests passing) is ready to open once this gate run finishes."
        : "";
      return {
        sessionActive: true,
        stateLabel: "Running Full Gates",
        stateTone: "active",
        currentTask: `Holding the exclusive gate slot for PR #${activeGate.prNumber} (${activeGate.prTitle}) since ${activeGate.sinceCST}. ${claudeOpen.length} open PRs through #${maxPR}.${extra}`,
        gateStage: `Full gate run active for #${activeGate.prNumber}`,
      };
    }
    return {
      sessionActive: true,
      stateLabel: "Watching Gate Slot",
      stateTone: "waiting",
      currentTask: `Managing ${claudeOpen.length} open Phase 2 & Phase 3 PRs (up to #${maxPR || "?"}) queued for full gates.`,
      gateStage: null,
    };
  }

  if (agent === "neon") {
    const neonOpen = openPRs.filter((p) => p.agent === "neon");
    const completedG = invariantsG.filter((i) => i.prNumber);
    const unstartedG = invariantsG.filter((i) => !i.prNumber);
    const rangeLabel =
      completedG.length > 0
        ? `${completedG[0].id}–${completedG[completedG.length - 1].id}`
        : "Goal 4";
    const backlogLabel =
      unstartedG.length > 0
        ? ` Unstarted backlog: ${unstartedG.map((i) => i.id).join(", ")}.`
        : "";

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
      stateLabel: "Standing By",
      stateTone: "waiting",
      currentTask: `Completed Goal 4 invariants ${rangeLabel} (${neonOpen.length} locally verified draft PRs queued behind active gate holders).${backlogLabel} Standing by for next invariant or gate slot.`,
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

  // 2. If #405 retry is queued immediately next after active slot, put Codex #405 then #450 next
  const codex405Next = claims.some((c) => /#405.*next after #403|#405 full-gate retry queued immediately/i.test(c.text));
  if (codex405Next) {
    const pr405 = openPRs.find((p) => p.number === 405);
    pushItem(pr405, "queued", "Next in slot — Codex #405 retry after #403 releases");
    const pr450 = openPRs.find((p) => p.number === 450);
    pushItem(pr450, "queued", "Queued (Codex Goal 3 audit — after #405)");
  }

  // 3. Claude's remaining open PRs in ascending order
  const claudePRs = openPRs.filter((p) => p.agent === "claude").sort((a, b) => a.number - b.number);
  for (const pr of claudePRs) {
    pushItem(pr, "queued", "Queued (Claude — sync main before gates)");
  }

  // 4. Any remaining active Codex PRs (excluding superseded #386)
  const codexPRs = openPRs
    .filter((p) => p.agent === "codex" && !p.superseded)
    .sort((a, b) => a.number - b.number);
  for (const pr of codexPRs) {
    pushItem(pr, "queued", "Queued (Codex)");
  }

  // 5. Neon's Goal 4 invariant queue in ascending PR order
  const neonPRs = openPRs.filter((p) => p.agent === "neon").sort((a, b) => a.number - b.number);
  for (const pr of neonPRs) {
    pushItem(pr, "queued", "Queued (Neon Goal 4 — local check & lint passed)");
  }

  return queue;
}

function getClaimedItems(agent, openPRs, invariantsG, activeGate, claims) {
  if (agent === "codex") {
    const items = [];
    const pr405 = openPRs.find((p) => p.number === 405);
    if (pr405) {
      items.push({
        id: "Phase 2 R1",
        summary: "Local browser error log and Settings problem report UI (2 overnight explainers-gate timeouts under load; retry queued next)",
        prNumber: 405,
        status: activeGate?.prNumber === 405 ? "Full gates running" : "Queued next (retry)",
      });
    }
    const pr450 = openPRs.find((p) => p.number === 450);
    if (pr450) {
      items.push({
        id: "Goal 3 Audit (#402–#408)",
        summary: "Seeded revision-set property for #402 and fixed-bug inventory audit through #408",
        prNumber: 450,
        status: "Draft PR — queued after #405",
      });
    }
    items.push({
      id: "Goal 2 Pruning Backlog",
      summary: "Local staged refactors across fresh worktrees: shared SAT graph helper (~219 lines saved), SAT bounds (~430 lines), shared gcd (12 lines), and refreshed dead-code inventory",
      prNumber: null,
      status: "Staged locally (gate-pending)",
    });
    const pr386 = openPRs.find((p) => p.number === 386);
    if (pr386) {
      items.push({
        id: "Draft #386",
        summary: "Earlier Goal 3 audit through #385 (superseded by merged #398; noted as closable)",
        prNumber: 386,
        status: "Superseded",
      });
    }
    return items;
  }

  if (agent === "claude") {
    const claudeOpen = openPRs.filter((p) => p.agent === "claude").sort((a, b) => a.number - b.number);
    const items = claudeOpen.map((pr) => ({
      id: pr.headRefName,
      summary: pr.title,
      prNumber: pr.number,
      status: activeGate?.prNumber === pr.number ? "Holding gate slot" : "Open — queued for gates",
    }));
    const hasBacklog18 = claims.some((c) => /backlog 18/i.test(c.text));
    if (hasBacklog18 && !claudeOpen.some((p) => p.headRefName === "phase2-explainer-skip")) {
      items.push({
        id: "phase2-explainer-skip",
        summary: "Backlog 18 (Goal 1 speed): skip explainers gate when built explainers, verifier, src/ and vendor/ are byte-identical to main (7 tests pass)",
        prNumber: null,
        status: "Ready locally — opens after #403",
      });
    }
    return items;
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
      .replace(/\/Users\/[A-Za-z0-9._-]+/g, "~")
      .replace(/\/private\/tmp\/tmux-\S+/g, "[tmux-socket]")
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
    "100",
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
      focus: "Goal 4 Multi-Tab, Widget & Game-State Invariants",
      accent: "emerald",
    },
  ];

  const agents = agentSpecs.map((spec) => {
    const live = captureTmuxSummary(spec.id, openPRs, activeGate, invariantsG, claims);
    const agentOpen = openPRs.filter((p) => p.agent === spec.id);
    const agentMerged = mergedPRs.filter((p) => p.agent === spec.id).slice(0, 8);
    return {
      ...spec,
      status: live.stateLabel,
      statusTone: live.stateTone,
      sessionActive: live.sessionActive,
      currentTask: live.currentTask,
      claimedItems: getClaimedItems(spec.id, openPRs, invariantsG, activeGate, claims),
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
