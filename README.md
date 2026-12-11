# Agents Task Dashboard

Public read-only status dashboard for the autonomous coding agents (`codex`, `claude`, `neon`) working on [`nuocmam/interesting-math-67`](https://github.com/nuocmam/interesting-math-67).

## What It Shows

- **Gate Queue & Exclusive Lock**: Which agent currently holds the machine-wide test gate slot and the ordered queue of PRs waiting behind it.
- **Per-Agent Cards**: Current task summary, active claimed items, open PRs (draft/ready status and check rollup), and recent merges with timestamps in **CST**.
- **Goal 4 Invariants (G1–G7)**: Summary of Neon's multi-tab and game-state invariant findings.
- **Last Updated (CST)**: Timestamp of the most recent data refresh.

## Updating the Dashboard

Regenerate `data/dashboard.json` locally (read-only against the workspace and GitHub):

```bash
node scripts/generate.mjs
```

Regenerate, commit, and push to `main` (updates GitHub Pages automatically):

```bash
./scripts/refresh-and-push.sh
```

## Public Safety

This repository and its GitHub Pages site are public. `scripts/generate.mjs` summarizes agent activity into structured metadata and runs an automated safety check to prevent secrets, tokens, emails, local home paths, or raw terminal output from being written to `data/dashboard.json`.
