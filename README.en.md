# Control Tower for Google Antigravity

**[简体中文](README.md) | [English](README.en.md)**

[![CI](https://github.com/Hi-Jiajun/agy-control-tower/actions/workflows/ci.yml/badge.svg)](https://github.com/Hi-Jiajun/agy-control-tower/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-1.12.0-0ea5e9)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-339933)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-8b5cf6)](plugin/plugin.json)

A universal **Chief-of-Staff Control Tower** native plugin for **Google Antigravity**. It gives every complex project **one clean, persistent coordinator conversation + a live visual Aux Pane dashboard** — keeping your main chat focused on architecture, decisions, and acceptance while delegating heavy file reads, multi-file coding, and test runs to hidden background surfaces (native `swarm`, `invoke_subagent`, `run_workflow`).

---

## Why Control Tower?

Long-running or multi-agent workflows in IDE coding agents often hit five recurring bottlenecks:

1. **Coordinator Context Rot**: Mixing architectural planning with massive file reads and build logs causes rapid context compactions and forgotten constraints.
2. **Sidebar Session Sprawl**: Spawning top-level conversations for every subtask floods the left sidebar and makes progress tracking painful.
3. **Parallel Edit & Hardware Collisions**: Concurrent agents overwrite overlapping files or contend for exclusive hardware/ports without ownership boundaries.
4. **Foreground Interruptions**: Background completion pings interrupt the developer mid-thought during active planning turns.
5. **Suboptimal Model Routing & Cache Thrashing**: Dual-layer model switches on short coordinator turns waste cold-input tokens, while parallel workers lack explicit comfort-zone model assignments.

**Control Tower** solves these with **4-event targeted lifecycle hooks + a zero-dependency real-time SSE Aux Pane Sidecar + first-class `/boost` deep-investigation integration + an on-demand Chief-of-Staff Skill**, while staying **100% silent in workspaces that do not use it** (`components.rules === 0`, zero global always-on rules).

---

## Architecture Overview

```mermaid
flowchart TB
  User["Developer (Single Coordinator Chat & Aux Pane UI)"]
  L0["L0 Chief-of-Staff Coordinator (Single-Model Neon XHigh)"]
  Board["Aux Pane Live Board (SSE Stream / Multi-Workspace Drawer / 3-Tier Settings)"]
  Hooks["4-Event Lifecycle Hooks (SessionStart / PreInvocation / PreToolUse / Stop)"]
  Sentinel["Zero-Token Dual Sentinel & Focus Gate Priority Inbox (P0 / P1 / P2)"]
  Store["3-Tier Source of Truth (ROADMAP.md + roadmap.json + SESSION-REGISTRY.md)"]

  subgraph Surfaces["Unified 4-Surface Dispatch (Hidden-First, Zero Sidebar Clutter)"]
    Swarm["Native Swarm (Orchestrator Neon/Carbon + share/branch Isolation)"]
    Subagent["Subagent (research / self Focused Tasks)"]
    Workflow["Workflow (Deterministic Multi-Stage Pipelines)"]
    TopLevel["Allowlisted Top-Level Sessions (Live Human Supervision / Epic Slots)"]
  end

  User <--> L0
  User <--> Board
  L0 --> Surfaces
  Board <--> Store
  Hooks <--> Store
  Surfaces --> Hooks
  Hooks --> Sentinel
  Sentinel --> Board
  Sentinel -. "Batch Wake when Idle / Silent Digest when Focused" .-> L0
```

---

## 3-Minute Quick Start

### 1. Prerequisites
- **Google Antigravity** (IDE & official `agy` CLI)
- **Node.js `>= 20.0.0`** (100% zero third-party npm dependencies — no `npm install` needed! Node `>= 22` recommended for running the optional headless browser CDP UI smoke suite)
- Runs on **Linux, macOS, and Windows**

### 2. Install the Plugin

```bash
git clone https://github.com/Hi-Jiajun/agy-control-tower.git
cd agy-control-tower

# Optional: validate the pure ./plugin bundle in strict mode
agy plugin validate --strict ./plugin

# Install via the official Antigravity CLI
agy plugin install ./plugin
```

### 3. Launch Your First Coordinator Session

1. Open the **Control Tower** panel in the Antigravity right-hand **Aux Pane** and initialize your workspace in one click from the onboarding screen:
   - **Standard Workspace Mode (Recommended)**: Creates `.agents/SESSION-REGISTRY.md` inside your project;
   - **Zero-Intrusion Managed Mode (Clean Repo)**: Stores state under `<appData>/plugin_data/control-tower/`, leaving **zero untracked files** in shared team Git repositories (you can also switch anytime under **Settings -> Current Workspace**).
2. Start a new coordinator conversation (recommended L0 model: **`Gemini 4 Neon (XHigh)`**) and click one of the starter prompts or send:
   > `Activate the control-tower skill, perform a read-only cold-start audit of this workspace, and initialize or verify SESSION-REGISTRY.md.`

---

## Aux Pane Live Dashboard Tour

Crafted in Google Antigravity's native monochrome design language with direct host theme token binding, a compact 2-row frosted sticky header (`<= 88px`), GPU-accelerated sliding tab & segmented indicators, grouped native `<select>` model pickers, and `stateSig` zero-payload silent poll short-circuiting:

| Tab | What You Can Do in One Click |
| --- | --- |
| **Overview (`总览`)** | **Controller Card** (live online indicator, Boost activation badge, compaction counter, jump to chat, 1-click `/boost` launch, self-contained `[CT_LEARN_REQUEST]` retrospective trigger, pre-authorized handover spawn); **Single & Multi-Slot Leases** (collapses to 1 line when `IDLE`, supports `### 1.x` per-slot release when held); **Sentinel Inbox** (`P0/P1/P2` triage, Focus Gate anti-interruption, batch deliver to coordinator) |
| **Subtasks (`子任务`)** | Unified 2x2 Execution Surfaces grid (Swarm / Subagent / Workflow / Top-Level), live Native Swarm roster with worktree isolation badges & 1-click `waiting` member cleanup, direct dispatch form with mode pills (`Normal / /plan / /boost / /teamwork / /goal`) and **dual-mode slash routing** (`controller_boost` unattended relay vs `draft_window` empty window pre-creation via official `CreateConversation`), **truncation-proof `/boost` tracker (`BOOST 已激活` vs amber `未激活(纯文本)`) with 2-level nested stage visibility & 1-click relay**, and inline session ID probe |
| **Roadmap (`路线图`)** | Optional `ROADMAP.md` goal editor + `roadmap.json` dependency tree: semantic `READY` / `ACTIVE` / `BLOCKED` borders, cycle rejection, parallel directory conflict alerts, `.agents/handoffs/` inline preview, and 1-click hidden-surface, `/boost` controller dispatch, or empty `/boost` draft window creation |
| **Queue (`待办`)** | Task queue manager with plain task-type presets and WebView-safe inline 2-step delete confirmation |
| **Registry (`台账`)** | 6 ready-to-copy orchestration & handover prompt templates above a SHA-256 optimistic-locked `SESSION-REGISTRY.md` editor (with 1-click archive rollover to `SESSION-ARCHIVE.md` past 50 entries) |
| **Settings (`设置`)** | Isolated **Runtime & Logs / Models & Rules / Current Project** 3-tier configuration, **14 paired `[Model + Independent Thinking]` pickers** strictly matched to each model's real supported tiers (`Neon/Hydrogen`: `Extra High/High/Medium/Low`; `Carbon/Claude 5.5`: `High/Medium/Low`; `GPT-OSS 120B`: `Medium`; custom models: full `Auto..Max` spectrum), expandable **dual-stage `Orchestrator` (Planner + Executor)** controls, dedicated `boostModel` config, out-of-the-box `compatible` model mode, and **1-click redacted diagnostic feedback bundle** |

---

## Typical Daily Workflows

1. **Read-Only Cold Start**: Run the starter prompt in a fresh conversation -> the coordinator audits repo rules & exclusive hardware constraints, registers its `conversationId`, and reports a concise workspace summary.
2. **Hidden-Surface Feature Dispatch**: Ask the coordinator to build or debug a module -> it recommends the optimal hidden surface via `ask_question` (e.g., native `swarm` with `workspace: "share"` + `Orchestrator (Neon Extra High)`), keeping your left sidebar completely clean.
3. **Uninterrupted Deep Planning + Milestone Unlocks**: Keep discussing architecture in the foreground while the zero-token Sentinel quietly files background completions into the Inbox; review & mark `W1` done in the Roadmap tab to automatically unlock downstream `W2`.
4. **Smart `/learn` & Seamless Handover**: Distill reusable repo rules via `learning_proposal.md` at milestones, and spawn a pre-authorized successor coordinator in one click once compactions reach the configurable threshold (default `5`).

---

## Key Capabilities

- **Hidden-Surface-First Dispatch & 4-Surface Navigator**: Routes 80%+ of coding, review, and verification tasks to native `swarm` (with `share` / `branch` worktree isolation and zero-cost `waiting` hibernation), `invoke_subagent`, and `run_workflow`.
- **Zero-Token Sentinel & Foreground Focus Gate**: Sidecar timer + throttled Hook sweeps detect worker errors, stuck sessions, and high compactions with **0 LLM tokens**, filing events into `inbox.json` (`P0` blocker / `P1` milestone / `P2` routine) and deferring preemptive wakeups while you are actively chatting.
- **`PreToolUse` Cross-Tool Registry Guard & Dual-Evidence Handover**: Protects `SESSION-REGISTRY.md` across both built-in `write_file` / `edit_file` and MCP batch edit tools (`apply_edits` / `call_mcp_tool`), while seamlessly authorizing legitimate controller handovers.
- **3-Tier Hybrid Roadmap DAG**: Combines `ROADMAP.md` (north-star invariants), `roadmap.json` (DAG dependencies, file ownership conflict checks, ready-node unlocking), and `SESSION-REGISTRY.md` with one-click hidden-surface dispatch from the board.
- **Smart Dual-Trigger `/learn` Loop**: Workers never mutate `AGENTS.md` directly; instead they attach optional 1-3 line candidate lessons on `[CT_REPORT:DONE]`. Dashboard retrospective buttons send a self-contained **`[CT_LEARN_REQUEST]`** prompt (no UI slash chip required), and the coordinator proposes structured `learning_proposal.md` updates at milestones or user corrections (with 15-minute anti-spam throttling).
- **Honest Public API Boundary & Dual-Mode `/` Activation**: In conversations started via official `POST /product.v1.ConversationService/CreateConversation` or `agentapi`, **standard built-in tools, enabled MCP tools, and plugin skills loaded explicitly via `read_file` on `SKILL.md` work 100% normally**, while plain-text `"/boost"`, `"/plan"`, `"/teamwork"`, `"/goal"`, and `"/learn"` are never parsed into UI slash chips by the server. Using **only official documented APIs**, Control Tower supports both **unattended `controller_boost`** (`[CT_BOOST_DISPATCH]` with explicit `invoke_subagent(..., Model="inherit")`) and **`draft_window`** (empty idle `CreateConversation` without `prompt` + clean prefix-free clipboard copy + modal guide to pick the `/` chip), backed by bounded `transcript_full.jsonl` fallback verification splitting `boostActivated` vs `boostIntended` so unactivated plain-text sessions never show false-green badges.
- **Defense-in-Depth Local Security**: Loopback-only (`127.0.0.1`) HTTP server with `crypto.timingSafeEqual` token auth, `Host` DNS-rebinding protection, strict URL-parsed `Origin` & `Sec-Fetch-Site: cross-site` CSRF blocking, multi-level symlink escape prevention, and automatic Linux/macOS/Windows path & token redaction in rotating flight logs.

---

## Empirical L0-L4 Comfort-Zone Model Routing

Calibrated against real multi-day session telemetry (prompt-cache hit rate, cold-input overhead, and edit mismatch rate). All 6 scenarios are customizable globally or per-workspace under the **Settings** tab (including a **Custom Allowlist** mode that dynamically syncs custom model IDs across all 14 model pickers):

| Tier | Typical Workload | Default Model | Explicit CLI / Swarm ID | Empirical Rationale |
| --- | --- | --- | --- | --- |
| **L0 Coordinator** | Triage, dispatch decisions, lease & registry updates, handover | Single-model **`Gemini 4 Neon (XHigh)`** | `gemini-4-neon-xhigh` | Eliminates 40%-63% dual-model switch cold-input overhead on short interactive turns |
| **L1 Light Scan** | Read-only search fan-out, log triage, compliance checks | Single-model **`Gemini 4 Hydrogen (XHigh)`** | `gemini-4-hydrogen-xhigh` | Fast single-pass execution with highest quota efficiency |
| **L2 Standard Dev** | Multi-file features, bug fixes, unit tests, primary Swarm workers | **`Orchestrator (Neon Extra High)`** | `gemini-pro-orchestrator-neon` | Deep upfront planning + fast execution; 94%+ cache hit & <1% edit mismatch in Swarm |
| **L3 Deep Debug** | Cross-layer crashes, subtle race conditions, architecture audits | **`Gemini 4 Carbon (High)`** (or `Orchestrator Carbon`) | `gemini-4-carbon-high` / `gemini-pro-orchestrator` | Flagship `Carbon (High)` reasoning for deep architectural root-cause analysis |
| **`/boost` Deep Hunt** | Stubborn low-level bugs, multi-pass independent refutation audits | **`Gemini 4 Neon (XHigh)`** | `gemini-4-neon-xhigh` | Dedicated `/boost` tier with 2-level nested pipeline visibility & 1-click controller relay |
| **L4 Integration** | Multi-branch merge verification, full release gates | **`Orchestrator (Neon Extra High)`** | `gemini-pro-orchestrator-neon` | Balances cross-module synthesis with fast verification loops |

---

## Development, Quality Gates & Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) before submitting a PR.

```bash
# Install cross-platform local pre-commit hygiene & version-sync git hooks
npm run setup-hooks

# Run cross-platform CI suite (38 unit tests + 17 replays + 17 skill evals + offline validator; no agy CLI needed)
npm run ci

# Run full local 4D release gate (adds 36-check real headless Chrome CDP UI smoke + official agy --strict validation)
npm run gate

# Check live local installation health or manage rollback snapshots
npm run doctor
npm run release:list
```

## License

Released under the [MIT License](LICENSE).
