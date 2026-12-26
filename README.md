# Kivo

> **Calm multi-machine AI agent control plane, full-duplex voice dispatcher & controlled Windows CUA companion.**
>
> Orchestrate **Antigravity**, **DeepSeek Harness (DSH)**, **Codex**, **Claude Code**, **Cursor**, and **WorkBuddy** across all your machines — with cloud dual-engine realtime voice calls, background-first L1/L2 hybrid desktop automation, synced bi-temporal user memory & prompt library, unified cross-device permissions, and zero big-tech IM lock-in.

[简体中文](./README.zh-CN.md) · [v0.8.x Validation & Windows CUA Boundaries](./docs/review-080.md) · [v0.6.2 Skill Hub, Memory & Fonts](./docs/usage-062.md) · [Architecture](./docs/ARCHITECTURE.md) · [Docker Self-Hosting](./deploy/docker-compose.yml)

![Kivo Agent Studio](./docs/screenshots/overview.png)

| Seated Pixel Subagent Office | Live Steps, Plan, Quotas & tok/s |
| --- | --- |
| ![Subagent Office](./docs/screenshots/subagent_office.png) | ![Agent detail](./docs/screenshots/agent_antigravity.png) |

| Mission Composer & Policy Preflight | Dot-Style Companion & Voice Call |
| --- | --- |
| ![Dispatch Mission Composer](./docs/screenshots/dispatch.png) | ![Popover Companion](./docs/screenshots/popover.png) |

---

## Highlights (v0.8.6)

- **Intra-Vendor Model Downgrade Detection, Live Agent Model Catalog Dropdowns, High-Contrast Dark Menus & 1-Click NSIS Tray Shutdown (`v0.8.6`)**:
  - **Model-Identity & Tier-Downgrade Verdict Engine**: Canonical model-equivalence & intra-family tier comparison across all 89 Dubias reference models — immediately flags intra-vendor downgrades/substitutions (e.g., requesting `gpt-6.3-astra` while receiving `gpt-5.6-luna`) with red `疑似模型降档 / 替换` alerts (retroactively correcting saved history records) and mode-accurate status labels.
  - **Live Per-Agent Model Picker & Custom High-Contrast Dropdowns**: Automatically discovers selectable models from `~/.codex/models_cache.json`, `agy models`, and `~/.claude/settings.json` in a searchable + custom-ID combobox; replaces native Windows `<select>` popups in Agent Probe with themed Kivo popover menus and fixes dark-mode `<select>` contrast app-wide.
  - **NSIS 1-Click Running-App Shutdown (`installer.nsh`)**: Double-clicking `Kivo-Setup-*.exe` while Kivo is running in the system tray now prompts once and automatically closes background Kivo processes before upgrading.

- **In-App Updater Retry Unblocking & Window-Control Accessibility Hotfix (`v0.8.5`)**:
  - Decouples `kivo:updates` `"check"` IPC return from pending user offer confirmation so clicking "Retry" inside a failed update modal never deadlocks the three offer buttons (`Skip` / `Remind Later` / `Update & Restart`).
  - Adds an explicit `×` close button, `Escape` shortcut, and backdrop-click dismiss on the in-app update modal, and elevates the custom window controls (`- / □ / ×`) above all modal backdrops so Kivo can always be minimized or closed normally.

- **Async Zero-Residue Coding Agent Probe (Dubias 89-Model Bank), Full Thinking-Token Ledger, Expanded MCP Sync & Unified `v2` GPU-Composited Robot Suite (`v0.8.4`)**:
  - **Async Multi-Agent Capability & Model-Fingerprint Probe**: Non-blocking background probe jobs (`HTTP 202` + 2s live progress sync, immune to cross-device proxy timeouts) combining 3 deterministic anti-degradation coding challenges with the official MIT **`lmfpd-sdk`** 89-model Dubias numerical-preference detector; persists standalone redacted `schema: 3` detail records (`~/.kivo/probes/<probeId>.json`) **before** automatically cleaning temporary CLI probe sessions with crash-safe recovery.
  - **Antigravity Protobuf `.db` Thinking-Token Reconciliation & Codex/DSH MCP Sync**: Reconciles `conversations/*.db` + WAL Protobuf `thinking_tokens` into the 30-day usage ledger (100% Gemini coverage + cold-start tail fast-fill), extends Skill Hub MCP sync & byte-identical rollback to **Codex `config.toml`** and **DeepSeek Harness `cordis.patch.yml`**, removes unused Hive UI, and enforces zero raw native OS confirm/alert/prompt dialogs repo-wide.
  - **Unified `v2` Sleek Robot Suite (`-51%` to `-81%` 20-Bot CPU)**: Single-animation `steps()` horizontal sprite strips for Pixel & Subagent Office bots plus GPU-composited CSS box layers for Vector `v2` (`0%` per-frame layout, 3-zone automatic Agent theme-accent tinting, 3-frame state transitions, and full reduced-motion support) while preserving pure `v1` Kivo main character.

- **Cross-Device Skill Hub & MCP Sync, Global Agent Rules & UI Precision Polish (`v0.8.3`)**:
  - **Skill Hub Batch Toolbar, Newest-First Conflict Resolution & Peer Bundle Sync**: Select-all / invert / unmanaged-only / Shift-range batch toolbar, 4-tier newest-version recommendation (`version > mtime > source tier`) with side-by-side `SKILL.md` diff modal, `"Updatable"` badges, HMAC-authenticated cross-device managed Skill bundle pull with `SHA-256` verification, and atomic **MCP Server cross-agent sync** (`Claude Code / Antigravity / Cursor / WorkBuddy`).
  - **App-Wide Prompt Library Sync & 1-Click Global Agent Rules**: Automatic background peer sync for pre-existing local prompts, same-title variant preservation, and marker-bounded 1-click injection/rollback into `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`, and `~/.gemini/GEMINI.md`.
  - **Session & UI Polish**: Strict UUID filtering eliminating Antigravity `tempmediaStorage` phantom sessions, Codex context-preamble title purification, WorkBuddy temp-folder collapsing, unified custom vector checkboxes, and zero legacy controller copy.

- **De-Controllerized Symmetric Peer Mesh & DHCP Auto-Rediscovery (`v0.8.2`)**:
  - **Zero Single-Point-of-Failure**: Every desktop instance runs on its own local control plane + multi-peer uplink pool — powering off or sleeping *any* machine leaves every other machine 100% online with zero degraded banners or blocked software updates.
  - **Privacy-Preserving LAN UDP Auto-Discovery & Symmetric Sync**: Rolling `HMAC-SHA256` UDP beacons (leaking zero cleartext hostname or node ID on campus/dorm Wi-Fi) automatically rediscover paired peers after power-outage DHCP IP changes; permissions, prompt library, bi-temporal memory, inline custom device names, `AES-256-GCM` encrypted LLM/Realtime API keys, and symmetric file pulls (`Downloads/Kivo` on whichever machine initiates retrieval) converge bidirectionally across all associated PCs.

- **Cloud Dual-Engine Full-Duplex Realtime Voice (`@kivo/voice`)**:
  - **Zero Heavy Local Models**: Native full-duplex WebSocket Realtime bridge (**Alibaba Bailian `Qwen3.8-Omni-Flash-Realtime`**, OpenAI Realtime, Gemini Live, or custom proxy) with automatic cloud-cascade fallback (SenseVoice/Whisper ASR + streaming LLM + Neural TTS).
  - **Speculative Read-Only Prefetch & Semantic EoT**: Two-stage semantic end-of-turn protection, always-on barge-in (`barge-in != hangup != cancel background task`), and mid-utterance read-only speculative RPC prefetching (cutting tool-call wait latency by **85.7%** with automatic rollback on spoken self-corrections).
- **Controlled L1/L2 Hybrid Windows CUA Engine (`CuaBridge.exe`, 36 KiB)**:
  - **Background-First, Zero Mouse Hijack**: Persistent `--daemon` IPC pipe (`CacheRequest` UIA tree inspection + 4-tier background input via UIA patterns / `PostMessage` + zero-clipboard Unicode & lossless `CF_HDROP` restoration).
  - **Dual-Anchor Skill Compilation & 4-Channel SAT Visual Relocation**: Compiles verified VLM trajectories into reusable parameterized skills (`cua-skills.json`, strictly scrubbed of user text) backed by a 4-channel 2D Integral Image (`ZNCC × RGB` + non-self-overlapping Lowe margin) pyramid (`0` VLM calls on repeat workflows, `INPUT_NO_VISUAL_EFFECT` pixel verification, and pre-export `REDACTED` password masking).
  - **Top-of-Screen Dynamic HUD & Global Kill Switch**: Translucent click-through screen border + top dynamic capsule (`"Kivo 正在使用你的电脑"`) with `Ctrl+Alt+S` instant emergency stop, cross-agent taint lattice, and monotonic `CommitBarrier` approval gates.
- **Cross-Device Synced Brain & Unified Permissions**:
  - **Unified Permission Mode (`Request Approval` / `Smart Guard` / `Full Access · Turbo`)**: Switching permission mode on *any* paired machine automatically syncs across all online & reconnecting devices while preserving each machine's local workspace allowlist and hard command blacklist.
  - **Bi-Temporal User Memory & Synced Prompt Library**: Versioned CRDT + tombstone sync across paired devices with automatic API-key/token redaction — switching underlying LLMs never loses your personal workflow habits or reusable `{{variable}}` document specifications.
  - **Skill Hub**: Read-only multi-drive & 6-agent skill scanner with full-directory SHA-256 deduplication, side-by-side conflict diffing, isolated adoption, multi-agent matrix sync, and verified rollback.
- **Multi-Agent Historical Usage Ledger & Auto Official Reference Pricing**:
  - Incremental offset-tracked 30-day SQLite usage ledger across **Antigravity**, **Codex**, and **Claude Code** (plus live telemetry for **DSH**, **Cursor**, and **WorkBuddy**), unified same-account quota deduplication, and out-of-the-box official reference cost estimation.
- **Frictionless LAN & Overlay Network Pairing**:
  - Smart interface classifier separates physical Wi-Fi/Ethernet LAN from **Tailscale / ZeroTier** cross-network addresses (filtering out dead WSL/Docker/VMware/TUN virtual switches), paired with an **offline zero-dependency SVG QR code**, one-paste URL+code auto-split, verified local update package caching, and disconnected-controller update bypass.

---

## Architecture

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for full topology diagrams, state machine, Adapter Protocol, dual-layer permission engine, CUA safety invariants, and voice pipeline.

```text
kivo/
├── packages/
│   ├── protocol/               # @kivo/protocol — schemas, policy, skill hub, bi-temporal memory, taint & CUA skill graph
│   ├── adapters/
│   │   ├── antigravity/        # @kivo/adapter-antigravity — live transcript, steps, quotas, L2 dispatch & 30d usage reader
│   │   ├── dsh/                # @kivo/adapter-dsh — live session watcher & L2 CLI dispatch
│   │   ├── codex/              # @kivo/adapter-codex — .zst rollout tailing, quotas, L2 CLI dispatch & 30d usage reader
│   │   ├── claude-code/        # @kivo/adapter-claude-code — JSONL watcher, Task subagents, L2 dispatch & 30d usage reader
│   │   ├── cursor/             # @kivo/adapter-cursor — workspaceStorage observer, window focus & cursor-agent dispatch
│   │   └── workbuddy/          # @kivo/adapter-workbuddy — PID + heartbeat watcher, abort, focus & webhook hooks
│   ├── local-daemon/           # @kivo/daemon — local HTTP/WS node, CuaBridge/ReadGuard native helpers, SQLite usage ledger
│   ├── cloud-server/           # @kivo/cloud — multi-node WSS gateway, full-duplex /ws/voice bridge, CUA planner, JWE pulls
│   ├── voice-engine/           # @kivo/voice — Realtime WebSocket + multi-protocol streaming cascade ASR/LLM/TTS
│   └── antigravity-plugin/     # @kivo/antigravity-plugin — Antigravity MCP App sidebar plugin
├── apps/
│   └── desktop-pet/            # Kivo Desktop (Electron + React + Vite singlefile + bundled OFL fonts + Ed25519 auto-updater)
├── skins/                      # Custom Avatar Skin API examples
└── deploy/                     # Production multi-stage Dockerfile & docker-compose.yml
```

---

## Quick Start

Requires **Node.js 22.5+** (uses built-in `node:sqlite`; tested on Node.js 22 & 24).

```bash
# 1. Install dependencies & build all 12 workspaces
npm install
npm run build

# 2. Run all automated tests
npm test

# 3. Launch Kivo Desktop (auto-starts resident Cloud + Local Node + Floating Pet + Studio)
npm run dev:pet
```

### Self-Host Cloud Control Plane (Docker)

```bash
cp deploy/.env.example deploy/.env
# Edit deploy/.env to set KIVO_CLOUD_TOKEN (and optional KIVO_CONSOLE_TOKEN)
docker compose -f deploy/docker-compose.yml up -d --build
```

### Build Windows Installer / Portable `.exe`

```bash
npm run package:win
```

---

## License

[MIT](./LICENSE) © 2026 NineSense9
