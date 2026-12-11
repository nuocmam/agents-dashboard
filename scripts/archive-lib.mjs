import fs from "node:fs";
import path from "node:path";

export function formatCST(dateInput = new Date()) {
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
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} CST`;
}

export function assertPublicSafe(text, label = "output") {
  const forbidden = [
    { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
    { name: "API key", re: /\b(?:sk-|AIza[0-9A-Za-z_-]{20,})\b/ },
    { name: "Email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
    { name: "Local macOS home path", re: /\/Users\/[A-Za-z0-9._-]+/ },
    { name: "Tilde home path", re: /~\/[A-Za-z0-9._-]+/ },
    { name: "Local tmux socket path", re: /\/private\/tmp\/tmux-/ },
    { name: "Private artifact link", re: /claude\.ai\/artifact\// },
  ];
  for (const rule of forbidden) {
    if (rule.re.test(text)) {
      throw new Error(`Public safety check failed: detected ${rule.name} in ${label}.`);
    }
  }
}

export function readVersions(versionsPath) {
  if (!fs.existsSync(versionsPath)) {
    return { latest: 0, versions: [] };
  }
  return JSON.parse(fs.readFileSync(versionsPath, "utf8"));
}

export function writeVersions(versionsPath, data) {
  const json = JSON.stringify(data, null, 2) + "\n";
  assertPublicSafe(json, path.basename(versionsPath));
  fs.writeFileSync(versionsPath, json, "utf8");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function archiveCurrentPage({
  sectionDir,
  versionEntry,
  extraDataPath = null,
  extraDataFilename = null,
  dataUrlFrom = null,
  dataUrlTo = null,
}) {
  const indexPath = path.join(sectionDir, "index.html");
  if (!fs.existsSync(indexPath) || !versionEntry) return false;

  const archiveDir = path.join(sectionDir, "archive", `v${versionEntry.version}`);
  const archiveIndex = path.join(archiveDir, "index.html");
  if (fs.existsSync(archiveIndex)) {
    return false;
  }

  fs.mkdirSync(archiveDir, { recursive: true });
  let html = fs.readFileSync(indexPath, "utf8");

  if (extraDataPath && extraDataFilename && fs.existsSync(extraDataPath)) {
    const dataText = fs.readFileSync(extraDataPath, "utf8");
    assertPublicSafe(dataText, `archive/v${versionEntry.version}/${extraDataFilename}`);
    fs.writeFileSync(path.join(archiveDir, extraDataFilename), dataText, "utf8");
    if (dataUrlFrom && dataUrlTo) {
      html = html.split(dataUrlFrom).join(dataUrlTo);
    }
  }

  // Rewrite relative links for archive/vN/ (2 levels deeper than section root)
  html = html
    .replace(/href="\.\.\/"/g, 'href="../../../"')
    .replace(/href="\.\.\/roadmap\/"/g, 'href="../../../roadmap/"')
    .replace(/href="\.\.\/orchestration\/"/g, 'href="../../../orchestration/"')
    .replace(/href="\.\/archive\/"/g, 'href="../"');

  const banner = `
    <div class="archive-banner" role="region" aria-label="Archived version notice" style="background:linear-gradient(90deg,rgba(245,158,11,0.18),rgba(180,83,9,0.22));border-bottom:1px solid rgba(251,191,36,0.45);color:#fde68a;padding:0.7rem 1.25rem;font-size:0.86rem;text-align:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Inter,Helvetica,Arial,sans-serif;">
      <strong>Archived Version — v${versionEntry.version} (${escapeHtml(versionEntry.updatedAtCST)})</strong> · Historical snapshot for walkback.
      <a href="../../" style="color:#93c5fd;font-weight:700;margin-left:0.55rem;text-decoration:underline;">View Latest →</a>
      <span style="opacity:0.55;margin:0 0.4rem;">|</span>
      <a href="../" style="color:#e2e8f0;text-decoration:underline;">All Previous Versions</a>
    </div>`;

  if (!html.includes("archive-banner")) {
    html = html.replace(/<body([^>]*)>/i, `<body$1>${banner}`);
  }

  assertPublicSafe(html, `archive/v${versionEntry.version}/index.html`);
  fs.writeFileSync(archiveIndex, html, "utf8");
  return true;
}

export function writeArchiveIndex({ sectionDir, sectionTitle, sectionSubtitle, versionsData }) {
  const archiveDir = path.join(sectionDir, "archive");
  fs.mkdirSync(archiveDir, { recursive: true });

  const sorted = [...versionsData.versions].sort((a, b) => b.version - a.version);
  const rows = sorted
    .map((v) => {
      const isLatest = v.version === versionsData.latest;
      const href = isLatest ? "../" : `./v${v.version}/`;
      const badge = isLatest
        ? `<span class="badge badge-teal">Latest</span>`
        : `<span class="badge badge-amber">Archived</span>`;
      return `
        <a class="version-row" href="${href}">
          <div class="v-left">
            <span class="v-num">v${v.version}</span>
            ${badge}
            <span class="v-time">${escapeHtml(v.updatedAtCST)}</span>
          </div>
          <div class="v-note">${escapeHtml(v.note)}</div>
          <span class="v-go">${isLatest ? "Open latest →" : "Open snapshot →"}</span>
        </a>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(sectionTitle)} — Version Archive</title>
    <style>
      :root {
        --bg: #0b0f17;
        --surface: #121826;
        --surface-subtle: #182032;
        --border: #243047;
        --border-strong: #334361;
        --text: #f1f5f9;
        --text-muted: #94a3b8;
        --link: #60a5fa;
        --teal: #2dd4bf;
        --amber: #fbbf24;
        --radius: 14px;
        --radius-sm: 9px;
        --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Helvetica, Arial, sans-serif;
        --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      }
      *, *::before, *::after { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font-family: var(--font-sans);
        line-height: 1.55;
        -webkit-font-smoothing: antialiased;
      }
      a { color: inherit; text-decoration: none; }
      .page-shell { max-width: 960px; margin: 0 auto; padding: 1.5rem 1.25rem 3.5rem; }
      .site-header {
        display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start;
        gap: 1rem; margin-bottom: 1.5rem; padding-bottom: 1.15rem; border-bottom: 1px solid var(--border);
      }
      .eyebrow {
        font-size: 0.76rem; font-weight: 700; text-transform: uppercase;
        letter-spacing: 0.07em; color: var(--text-muted); margin-bottom: 0.3rem;
      }
      h1 { margin: 0; font-size: clamp(1.4rem, 2.5vw, 1.9rem); letter-spacing: -0.02em; }
      .subtitle { margin: 0.35rem 0 0; color: var(--text-muted); font-size: 0.92rem; }
      .nav-row { display: flex; flex-wrap: wrap; gap: 0.55rem; }
      .nav-pill {
        display: inline-flex; align-items: center; gap: 0.4rem;
        background: var(--surface); border: 1px solid var(--border-strong);
        border-radius: var(--radius-sm); padding: 0.52rem 0.88rem;
        font-size: 0.85rem; font-weight: 600;
      }
      .nav-pill:hover { border-color: var(--link); color: #93c5fd; }
      .list { display: flex; flex-direction: column; gap: 0.7rem; }
      .version-row {
        display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 1rem;
        background: var(--surface); border: 1px solid var(--border);
        border-radius: var(--radius-sm); padding: 0.95rem 1.1rem;
        transition: border-color 0.15s ease, background 0.15s ease;
      }
      .version-row:hover { border-color: var(--link); background: var(--surface-subtle); }
      .v-left { display: flex; align-items: center; gap: 0.55rem; flex-wrap: wrap; }
      .v-num { font-family: var(--font-mono); font-size: 1rem; font-weight: 700; color: var(--text); }
      .v-time { font-family: var(--font-mono); font-size: 0.79rem; color: var(--text-muted); }
      .v-note { font-size: 0.9rem; color: #cbd5e1; }
      .v-go { font-size: 0.82rem; font-weight: 600; color: var(--link); white-space: nowrap; }
      .badge {
        font-size: 0.72rem; font-weight: 700; padding: 0.16rem 0.52rem;
        border-radius: 999px; border: 1px solid var(--border-strong);
      }
      .badge-teal { color: var(--teal); background: rgba(45,212,191,0.14); border-color: rgba(45,212,191,0.36); }
      .badge-amber { color: var(--amber); background: rgba(245,158,11,0.14); border-color: rgba(251,191,36,0.36); }
      @media (max-width: 720px) {
        .version-row { grid-template-columns: 1fr; gap: 0.45rem; }
      }
    </style>
  </head>
  <body>
    <div class="page-shell">
      <header class="site-header">
        <div>
          <div class="eyebrow">Version History · Historical Walkback</div>
          <h1>${escapeHtml(sectionTitle)} Archive</h1>
          <p class="subtitle">${escapeHtml(sectionSubtitle)}</p>
        </div>
        <div class="nav-row">
          <a class="nav-pill" href="../">← Latest (v${versionsData.latest})</a>
          <a class="nav-pill" href="../../">Live Dashboard</a>
        </div>
      </header>
      <main class="list" aria-label="Archived versions">
        ${rows}
      </main>
    </div>
  </body>
</html>
`;

  assertPublicSafe(html, `archive/index.html`);
  fs.writeFileSync(path.join(archiveDir, "index.html"), html, "utf8");
}
