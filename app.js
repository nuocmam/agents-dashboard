const state = {
  data: null,
  filter: "all",
  prevAgent: "all",
  prevQuery: "",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function link(href, text, className = "") {
  const a = el("a", className, text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function agentBadge(agentId) {
  const label = agentId ? agentId.charAt(0).toUpperCase() + agentId.slice(1) : "Other";
  const cls = ["codex", "claude", "neon"].includes(agentId) ? `badge-${agentId}` : "badge-neutral";
  return el("span", `badge ${cls}`, label);
}

function statusBadge(label, tone) {
  const map = {
    active: "badge-active",
    waiting: "badge-waiting",
    idle: "badge-neutral",
    neutral: "badge-neutral",
  };
  return el("span", `badge ${map[tone] || "badge-neutral"}`, label);
}

function renderHeader(data) {
  document.getElementById("last-updated").textContent = data.lastUpdatedCST;
  const repoLink = document.getElementById("repo-link");
  repoLink.textContent = data.repo;
  repoLink.href = data.repoUrl;

  if (data.mainHead && data.mainHead.sha) {
    const pill = document.getElementById("main-head-pill");
    const val = document.getElementById("main-head-value");
    val.textContent = `${data.mainHead.sha} (${data.mainHead.timeCST})`;
    val.title = data.mainHead.subject || "";
    pill.hidden = false;
  }
}

function renderKPIs(data) {
  const grid = document.getElementById("kpi-grid");
  grid.replaceChildren();

  const holder = data.gateSlot.held
    ? `${data.gateSlot.active.agent.toUpperCase()} #${data.gateSlot.active.prNumber}`
    : "Free";
  const holderSub = data.gateSlot.held
    ? `Since ${data.gateSlot.active.sinceCST}`
    : "No active gate lock";

  const cards = [
    {
      label: "Active Gate Slot",
      value: holder,
      sub: holderSub,
    },
    {
      label: "Gate Queue Depth",
      value: String(data.summary.queuedForGates),
      sub: "1 active + queued PRs",
    },
    {
      label: "Worker Open PRs",
      value: String(data.summary.workerOpenPRs),
      sub: `${data.summary.totalOpenPRs} total open on repo`,
    },
    {
      label: "Recent Merges Tracked",
      value: String(data.summary.recentMergesTracked),
      sub: "Latest merges shown in CST",
    },
  ];

  for (const c of cards) {
    const card = el("div", "kpi-card");
    card.append(
      el("div", "kpi-label", c.label),
      el("div", "kpi-value", c.value),
      el("div", "kpi-sub", c.sub)
    );
    grid.append(card);
  }
}

function renderGateSection(data) {
  const lockBadge = document.getElementById("gate-lock-badge");
  const bannerWrap = document.getElementById("gate-active-banner");
  const tbody = document.getElementById("gate-queue-body");
  bannerWrap.replaceChildren();
  tbody.replaceChildren();

  if (data.gateSlot.held && data.gateSlot.active) {
    const active = data.gateSlot.active;
    lockBadge.className = "badge badge-warn";
    lockBadge.textContent = `Locked by ${active.agent.toUpperCase()} (#${active.prNumber})`;

    const banner = el("div", "gate-banner");
    const left = el("div");
    const title = el("div", "gate-banner-title");
    title.append(
      document.createTextNode("Active Gate Run: "),
      link(active.prUrl || data.repoUrl, `#${active.prNumber} — ${active.prTitle}`)
    );
    const detail = el(
      "div",
      "gate-banner-detail",
      `${active.stage || "Running full gates."} Started ${active.sinceCST}.`
    );
    left.append(title, detail);
    banner.append(left, agentBadge(active.agent));
    bannerWrap.append(banner);
  } else {
    lockBadge.className = "badge badge-ready";
    lockBadge.textContent = "Slot Free";

    const banner = el("div", "gate-banner is-free");
    banner.append(
      el("div", "gate-banner-title", "Exclusive gate slot is currently free."),
      el("span", "badge badge-ready", "Available")
    );
    bannerWrap.append(banner);
  }

  for (const item of data.gateSlot.queue) {
    const tr = el("tr", item.role === "active" ? "row-active" : "");
    const posTd = el("td", "", `#${item.position}`);
    const agentTd = el("td");
    agentTd.append(agentBadge(item.agent));

    const prTd = el("td");
    prTd.append(link(item.url, `#${item.prNumber} ${item.title}`, "pr-link"));

    const branchTd = el("td");
    branchTd.append(el("span", "branch-code", item.branch));

    const stateTd = el("td");
    stateTd.append(el("span", `badge ${item.isDraft ? "badge-draft" : "badge-ready"}`, item.isDraft ? "Draft" : "Ready"));

    const statusTd = el("td", "", item.statusText);

    tr.append(posTd, agentTd, prTd, branchTd, stateTd, statusTd);
    tbody.append(tr);
  }
}

function renderOpenPRsTable(prs) {
  if (!prs || prs.length === 0) {
    return el("p", "empty-note", "No open pull requests.");
  }
  const wrap = el("div", "table-wrap");
  const table = el("table", "data-table");
  table.innerHTML = `
    <thead>
      <tr>
        <th scope="col">PR</th>
        <th scope="col">Branch</th>
        <th scope="col">Status</th>
        <th scope="col">Checks</th>
        <th scope="col">Updated (CST)</th>
      </tr>
    </thead>
  `;
  const tbody = el("tbody");
  for (const pr of prs) {
    const tr = el("tr");
    const prTd = el("td");
    prTd.append(link(pr.url, `#${pr.number} ${pr.title}`, "pr-link"));

    const branchTd = el("td");
    branchTd.append(el("span", "branch-code", pr.headRefName));

    const statusTd = el("td");
    statusTd.append(
      el("span", `badge ${pr.isDraft ? "badge-draft" : "badge-ready"}`, pr.isDraft ? "Draft" : "Ready")
    );
    if (pr.superseded) {
      statusTd.append(document.createTextNode(" "), el("span", "badge badge-warn", "Superseded"));
    }

    const checksTd = el("td");
    const checkClass =
      pr.checks.state === "pass"
        ? "badge-ready"
        : pr.checks.state === "fail"
        ? "badge-danger"
        : pr.checks.state === "pending"
        ? "badge-warn"
        : "badge-neutral";
    checksTd.append(el("span", `badge ${checkClass}`, pr.checks.label));

    const timeTd = el("td", "time-cell", pr.updatedAtCST);

    tr.append(prTd, branchTd, statusTd, checksTd, timeTd);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

function renderMergesTable(merges, emptyText) {
  if (!merges || merges.length === 0) {
    return el("p", "empty-note", emptyText || "No recent merges recorded.");
  }
  const wrap = el("div", "table-wrap");
  const table = el("table", "data-table");
  table.innerHTML = `
    <thead>
      <tr>
        <th scope="col">PR</th>
        <th scope="col">Branch</th>
        <th scope="col">Merged (CST)</th>
      </tr>
    </thead>
  `;
  const tbody = el("tbody");
  for (const pr of merges) {
    const tr = el("tr");
    const prTd = el("td");
    prTd.append(link(pr.url, `#${pr.number} ${pr.title}`, "pr-link"));

    const branchTd = el("td");
    branchTd.append(el("span", "branch-code", pr.headRefName));

    const timeTd = el("td", "time-cell", pr.mergedAtCST);
    tr.append(prTd, branchTd, timeTd);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  return wrap;
}

function renderAgents(data) {
  const container = document.getElementById("agents-container");
  container.replaceChildren();

  const visibleAgents =
    state.filter === "all" ? data.agents : data.agents.filter((a) => a.id === state.filter);

  for (const agent of visibleAgents) {
    const card = el("article", "agent-card");
    card.setAttribute("aria-label", `${agent.name} status`);

    const header = el("div", "agent-card-header");
    const titleGroup = el("div", "agent-title-group");
    titleGroup.append(
      agentBadge(agent.id),
      el("h3", "", agent.name),
      el("span", "agent-focus", agent.focus)
    );
    header.append(titleGroup, statusBadge(agent.status, agent.statusTone));

    const body = el("div", "agent-body");

    // Current Task
    const callout = el("div", `task-callout accent-${agent.id}`);
    callout.append(el("h4", "section-label", "Current Task"), el("p", "", agent.currentTask));
    body.append(callout);

    // Claimed Items
    const claimsWrap = el("div");
    claimsWrap.append(el("h4", "section-label", `Claimed Items (${agent.claimedItems.length})`));
    const ul = el("ul", "claims-list");
    for (const item of agent.claimedItems) {
      const li = el("li", "claim-item");
      const top = el("div", "claim-top");
      const idEl = el("span", "claim-id", item.id);
      if (item.prNumber) {
        idEl.append(
          document.createTextNode(" · "),
          link(`${data.repoUrl}/pull/${item.prNumber}`, `#${item.prNumber}`)
        );
      }
      const badgeTone =
        item.status.toLowerCase().includes("running") || item.status.toLowerCase().includes("merged")
          ? "badge-ready"
          : item.status.toLowerCase().includes("superseded")
          ? "badge-warn"
          : "badge-neutral";
      top.append(idEl, el("span", `badge ${badgeTone}`, item.status));
      li.append(top, el("div", "claim-summary", item.summary));
      ul.append(li);
    }
    claimsWrap.append(ul);
    body.append(claimsWrap);

    // Open PRs
    const openWrap = el("div");
    openWrap.append(el("h4", "section-label", `Open PRs (${agent.openPRs.length})`));
    openWrap.append(renderOpenPRsTable(agent.openPRs));
    body.append(openWrap);

    // Recent Merges
    const mergesWrap = el("div");
    mergesWrap.append(el("h4", "section-label", `Recent Merges (${agent.recentMerges.length})`));
    const emptyMsg =
      agent.id === "neon"
        ? "No merges yet — 7 locally verified Goal 4 draft PRs are queued behind Codex and Claude."
        : "No recent merges recorded.";
    mergesWrap.append(renderMergesTable(agent.recentMerges, emptyMsg));
    body.append(mergesWrap);

    card.append(header, body);
    container.append(card);
  }
}

function renderOtherPRs(data) {
  const section = document.getElementById("other-section");
  const open = data.otherPRs?.open || [];
  const merged = data.otherPRs?.recentMerges || [];
  const total = open.length + merged.length;
  if (total === 0) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  document.getElementById("other-count").textContent = `${open.length} open · ${merged.length} merged`;
  const content = document.getElementById("other-content");
  content.replaceChildren();

  if (open.length > 0) {
    const wrap = el("div");
    wrap.append(el("h4", "section-label", `Open (${open.length})`), renderOpenPRsTable(open));
    content.append(wrap);
  }
  if (merged.length > 0) {
    const wrap = el("div");
    wrap.append(el("h4", "section-label", `Recently Merged (${merged.length})`), renderMergesTable(merged));
    content.append(wrap);
  }
}

function renderPreviousPRs(data) {
  const section = document.getElementById("previous-prs-section");
  const list = document.getElementById("previous-prs-list");
  const countBadge = document.getElementById("previous-prs-count");
  const isPrevTab = state.filter === "previous-prs";
  section.hidden = !isPrevTab;
  if (!isPrevTab) return;

  list.replaceChildren();
  const all = data.previousPRs || [];
  const q = state.prevQuery.trim().toLowerCase();

  const filtered = all.filter((pr) => {
    if (state.prevAgent !== "all" && pr.agent !== state.prevAgent) return false;
    if (!q) return true;
    const haystack = [
      `#${pr.number}`,
      pr.title,
      pr.headRefName,
      pr.explanation || "",
      ...(pr.highlights || []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  countBadge.textContent = `${filtered.length} of ${all.length} PRs`;

  if (filtered.length === 0) {
    list.append(el("p", "empty-note", "No merged pull requests match the current filter."));
    return;
  }

  for (const pr of filtered) {
    const card = el("article", "prev-pr-card");

    const head = el("div", "prev-pr-head");
    const titleRow = el("div", "prev-pr-title-row");
    titleRow.append(
      agentBadge(pr.agent),
      link(pr.url, `#${pr.number} ${pr.title}`, "prev-pr-title")
    );
    const meta = el("div", "prev-pr-meta");
    meta.append(
      el("span", "branch-code", pr.headRefName),
      el("span", "time-cell", `Merged ${pr.mergedAtCST}`)
    );
    head.append(titleRow, meta);
    card.append(head);

    if (Array.isArray(pr.highlights) && pr.highlights.length > 1) {
      const ul = el("ul", "prev-pr-bullets");
      for (const bullet of pr.highlights) {
        ul.append(el("li", "", bullet));
      }
      card.append(ul);
    } else {
      card.append(el("p", "prev-pr-explanation", pr.explanation || pr.title));
    }

    list.append(card);
  }
}

function renderActiveView(data) {
  const agentsContainer = document.getElementById("agents-container");
  const isPrevTab = state.filter === "previous-prs";
  agentsContainer.hidden = isPrevTab;
  if (!isPrevTab) {
    renderAgents(data);
  }
  renderPreviousPRs(data);
}

function wireTabs() {
  const buttons = [...document.querySelectorAll(".tab-btn")];
  const setFilter = (filter) => {
    state.filter = filter;
    for (const btn of buttons) {
      const active = btn.dataset.filter === filter;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    if (state.data) renderActiveView(state.data);
  };

  for (const btn of buttons) {
    btn.addEventListener("click", () => setFilter(btn.dataset.filter));
    btn.addEventListener("keydown", (e) => {
      const idx = buttons.indexOf(btn);
      if (e.key === "ArrowRight") {
        const next = buttons[(idx + 1) % buttons.length];
        next.focus();
        setFilter(next.dataset.filter);
      } else if (e.key === "ArrowLeft") {
        const prev = buttons[(idx - 1 + buttons.length) % buttons.length];
        prev.focus();
        setFilter(prev.dataset.filter);
      }
    });
  }

  const chips = [...document.querySelectorAll(".chip-btn")];
  for (const chip of chips) {
    chip.addEventListener("click", () => {
      state.prevAgent = chip.dataset.prevAgent;
      for (const c of chips) {
        c.classList.toggle("is-active", c === chip);
      }
      if (state.data) renderPreviousPRs(state.data);
    });
  }

  const searchInput = document.getElementById("previous-prs-search");
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      state.prevQuery = e.target.value;
      if (state.data) renderPreviousPRs(state.data);
    });
  }
}

async function init() {
  wireTabs();
  try {
    const res = await fetch("./data/dashboard.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    renderHeader(data);
    renderKPIs(data);
    renderGateSection(data);
    renderActiveView(data);
    renderOtherPRs(data);
  } catch (err) {
    const root = document.getElementById("dashboard-root");
    root.replaceChildren(
      el("div", "error-box", `Unable to load dashboard data (${err.message}).`)
    );
  }
}

init();
