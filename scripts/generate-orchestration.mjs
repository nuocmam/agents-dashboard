#!/usr/bin/env node
import fs from "node:fs";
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
const ORCH_DIR = path.join(ROOT_DIR, "orchestration");
const INDEX_PATH = path.join(ORCH_DIR, "index.html");
const VERSIONS_PATH = path.join(ORCH_DIR, "versions.json");

function parseNoteArg(argv) {
  const idx = argv.indexOf("--note");
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1].trim();
  return "Updated orchestration architecture page.";
}

function stampVersionMeta(html, version, updatedAtCST) {
  let out = html;

  // Update <title>
  out = out.replace(
    /<title>[^<]*<\/title>/,
    `<title>Agent Orchestration Architecture (v${version}) — interesting-math-67</title>`
  );

  // Update <h1> with version badge
  out = out.replace(
    /<h1>Agent Orchestration Map(?:\s*<span class="ver-pill">[^<]*<\/span>)?<\/h1>/,
    `<h1>Agent Orchestration Map <span class="ver-pill">v${version}</span></h1>`
  );

  // Ensure .ver-pill and .meta-strip styles exist
  if (!out.includes(".ver-pill")) {
    out = out.replace(
      "      /* Panels */",
      `      .ver-pill {
        display: inline-block;
        vertical-align: middle;
        margin-left: 0.4rem;
        font-family: var(--font-mono);
        font-size: 0.78rem;
        font-weight: 700;
        padding: 0.18rem 0.55rem;
        border-radius: 999px;
        color: var(--orch);
        background: rgba(45, 212, 191, 0.14);
        border: 1px solid rgba(45, 212, 191, 0.38);
      }

      .header-right {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 0.6rem;
      }

      .meta-strip {
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        font-size: 0.78rem;
        color: var(--text-muted);
      }

      .meta-chip {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 0.24rem 0.55rem;
        font-variant-numeric: tabular-nums;
      }

      /* Panels */`
    );
  }

  // Update or insert header-right block with Previous versions link + CST timestamp + version
  const headerBlock = `<div class="header-right" data-version-meta>
          <div class="header-actions">
            <a class="nav-pill" href="../">← Back to Live Dashboard</a>
            <a class="nav-pill" href="../roadmap/">Engineering Roadmap →</a>
            <a class="nav-pill" href="../holding-back/">Holding Us Back</a>
            <a class="nav-pill" href="./archive/">Previous versions</a>
          </div>
          <div class="meta-strip">
            <span class="meta-chip">Version: <strong>v${version}</strong></span>
            <span class="meta-chip">Last Updated: <strong>${updatedAtCST}</strong></span>
          </div>
        </div>`;

  if (out.includes("data-version-meta")) {
    out = out.replace(/<div class="header-right" data-version-meta>[\s\S]*?<\/div>\s*<\/header>/, `${headerBlock}\n      </header>`);
  } else {
    out = out.replace(/<div class="header-actions">[\s\S]*?<\/div>\s*<\/header>/, `${headerBlock}\n      </header>`);
  }

  return out;
}

function main() {
  const note = parseNoteArg(process.argv.slice(2));
  const nowCST = formatCST(new Date());
  const versionsData = readVersions(VERSIONS_PATH);

  // Archive the current live version before overwriting
  const currentEntry = versionsData.versions.find((v) => v.version === versionsData.latest);
  if (currentEntry) {
    const archived = archiveCurrentPage({
      sectionDir: ORCH_DIR,
      versionEntry: currentEntry,
    });
    if (archived) {
      console.log(`Archived orchestration v${currentEntry.version} -> orchestration/archive/v${currentEntry.version}/`);
    }
  }

  const nextVersion = (versionsData.latest || 0) + 1;
  const currentHtml = fs.readFileSync(INDEX_PATH, "utf8");
  const nextHtml = stampVersionMeta(currentHtml, nextVersion, nowCST);

  assertPublicSafe(nextHtml, "orchestration/index.html");
  fs.writeFileSync(INDEX_PATH, nextHtml, "utf8");

  versionsData.latest = nextVersion;
  versionsData.versions.push({
    version: nextVersion,
    updatedAtCST: nowCST,
    note,
  });
  writeVersions(VERSIONS_PATH, versionsData);

  writeArchiveIndex({
    sectionDir: ORCH_DIR,
    sectionTitle: "Agent Orchestration Map",
    sectionSubtitle: "Every published version of the orchestration architecture diagram, preserved for historical walkback.",
    versionsData,
  });

  console.log(`Published orchestration v${nextVersion} (${nowCST}) and updated orchestration/archive/index.html.`);
}

main();
