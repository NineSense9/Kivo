# Kivo

> **Calm multi-machine AI agent control plane & minimalist desktop companion.**  
> Orchestrate **Antigravity**, **DeepSeek Harness (DSH)**, **Codex**, **Claude Code**, **Cursor**, and **WorkBuddy** across all your machines — featuring pixel studio desks, seated subagent offices, live quotas & `tok/s`, streaming natural-language chat & voice calls, user-defined permission gates, and zero big-tech IM lock-in.

**0.8.0 · Local review build** · [Validation scope and Windows limits (中文)](./docs/review-080.md). This build keeps full local chat history separate from sync context, verifies Skill Hub rollback data, measures distinct voice events, and requires an on-screen control indicator before a native action. Existing installations are unchanged.

**0.6.2** · [Skill Hub, synced user memory, bundled fonts & themed modals (中文)](./docs/usage-062.md). Scans local Agent skills and custom drives with full-directory SHA-256 deduplication, conflict comparison, isolated adoption, and CC-Switch-style multi-agent matrix sync with preview & rollback. Adds local redacted User Memory Memo & continuous companion context synced across paired devices, 4 bundled SIL OFL 1.1 offline font suites with zero third-party preset names, bespoke in-app UpdateModal & layered Turbo confirmation modal, unified cross-device same-account quotas, collapsible sidebar Agents, redesigned Hive view, and scroll-locked execution timelines. Tested locally in isolation; not yet released.

**0.6.1** · [Active Codex threads, typography & guarded permissions (中文)](./docs/usage-061.md). Kivo checks active Codex threads even when the file date stays frozen. Use the session name, project and short ID to find a conversation. Sort by activity, usage or estimated cost. File Center is on the sidebar. The three permission modes preserve independent device rules. Full access requires a separate risk confirmation. Conversation history is stored locally in plain text. This build remains offline for review.

**0.6.0** · [Scheduling, lightweight Codex and diagnostics (中文)](./docs/usage-060.md). Save device and project aliases on the controller, compare eligible targets and prepare two individually approved Hive steps. A new managed Codex task can opt out of configured MCP servers for one run. File transfers reuse an authenticated response to carry the next single-use challenge. Export a local 24-hour summary from Tasks. This candidate has only been tested in isolation.

**0.5.12** · [Transfer sessions, execution timing and approval history (中文)](./docs/usage-0512.md). Approve within 3 minutes. After approval you can resume verified transfers for up to 30 minutes, with a 10-minute idle limit. Both Windows desktops need the new transfer protocol. Task details separate command waits, process exit, stream close and file verification. [Previous desktop workflow](./docs/usage-0511.md).

[简体中文](./README.zh-CN.md) · [0.5.10 saved reports, previews and task progress (中文)](./docs/usage-0510.md) · [0.5.9 file renewal, automatic retrieval and receipts (中文)](./docs/usage-059.md) · [0.5.8 usage reconciliation, task progress and ZIP preview (中文)](./docs/usage-058.md) · [0.5.7 usage history, scheduling and batch downloads (中文)](./docs/usage-057.md) · [Architecture](./docs/ARCHITECTURE.md) · [Docker Self-Hosting](./deploy/docker-compose.yml)

![Kivo Agent Studio](./docs/screenshots/overview.png)

| Seated Pixel Subagent Office | Live Steps, Plan, Quotas & tok/s |
| --- | --- |
| ![Subagent Office](./docs/screenshots/subagent_office.png) | ![Agent detail](./docs/screenshots/agent_antigravity.png) |

| Mission Composer & Policy Preflight | Dot-Style Companion & Voice Call |
| --- | --- |
| ![Dispatch Mission Composer](./docs/screenshots/dispatch.png) | ![Popover Companion](./docs/screenshots/popover.png) |

---

## Highlights (v0.4.0)

- **Multi-Agent Studio**: Every installed agent sits at its own pixel desk with live job-aware animations (coding, running commands, browsing, searching, reading, desktop CUA, waiting for approval, errors, and Zzz when idle) plus a cluster-wide **Efficiency & Token Analytics** bar.
- **Seated Pixel Subagent Office**: Whenever an agent spawns parallel subagents or swarms (Antigravity `invoke_subagent`/`swarm`, Codex `spawn_agent`, Claude Code `Task`), a continuous studio bench renders each subagent robot seated at its own monitor and keyboard in real time.
- **Six Built-In Agent Adapters**:
  - **Antigravity** — live transcript, steps, plan, subagents, quotas & L2 dispatch
  - **DeepSeek Harness (DSH)** — live session watcher & L2 CLI dispatch
  - **Codex** — live `.zst` rollout tailing, quotas, subagents & auto-discovered CLI dispatch
  - **Claude Code** — `~/.claude/projects` JSONL transcript, `Task` subagent watcher, L2 headless dispatch & abort
  - **Cursor** — workspaceStorage observer, window focus & `cursor-agent` dispatch
  - **WorkBuddy** — live PID + heartbeat watcher, abort, window focus & webhook hooks
- **Real-Time Voice Call & Natural-Language Control**:
  - **BYOK Multi-Protocol Brain**: Plug in any model & protocol (`openai-chat`, `openai-responses`, `anthropic-messages`, `gemini-generate`, `ollama-native`), persisted safely to `~/.kivo/cloud-config.json`.
  - **Hands-Free VAD + Push-to-Talk**: Built-in 16 kHz mono WAV recorder with RMS voice activity detection — works out-of-the-box offline on Windows via built-in SAPI (`zh-CN`), or connects to **SiliconFlow SenseVoice / Groq Whisper / OpenAI Whisper / FunASR**.
  - **Prefetched Streaming Neural TTS**: Plug in **SiliconFlow CosyVoice2 / OpenAI TTS / local Kokoro-FastAPI** with automatic fallback to local speech synthesis and instant barge-in.
  - **Chat-to-Dispatch & Approvals**: Stream responses token-by-token and ask Kivo in plain language to dispatch tasks or approve pending actions — always enforced through both cloud and local permission policies.
- **Desktop Companion QoL**: Seamless 60fps scalloped white puffball mascot (`KivoBlob`), `Alt+K` global summon hotkey, Windows System Tray with close-to-tray, optional auto-start on login, native OS approval/error notifications, native folder picker, and quick session controls (open directory, focus window, quick follow-up, abort).
- **Multi-Machine & Self-Hosted Cloud**: `@kivo/cloud` serves both the WebSocket multi-node gateway (`/ws/node`), offline task queue, independent alerts (`ntfy` / `Bark` / `Resend Email` / `Webhook`), and the hosted single-file Web Studio UI (`GET /`).

---

## Architecture

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for full topology diagrams, state machine, Adapter Protocol, dual-layer permission engine, and voice cascade pipeline.

```text
kivo/
├── packages/
│   ├── protocol/               # @kivo/protocol — schemas, state machine, policy engine, skin API
│   ├── adapters/
│   │   ├── antigravity/        # @kivo/adapter-antigravity
│   │   ├── dsh/                # @kivo/adapter-dsh
│   │   ├── codex/              # @kivo/adapter-codex
│   │   ├── claude-code/        # @kivo/adapter-claude-code
│   │   ├── cursor/             # @kivo/adapter-cursor
│   │   └── workbuddy/          # @kivo/adapter-workbuddy
│   ├── local-daemon/           # @kivo/daemon — local HTTP/WS hub, policy enforcer, cloud uplink
│   ├── cloud-server/           # @kivo/cloud — multi-node WSS gateway, offline queue, hosted UI, BYOK brain
│   ├── voice-engine/           # @kivo/voice — multi-protocol streaming LLM + ASR + Neural TTS
│   └── antigravity-plugin/     # @kivo/antigravity-plugin — Antigravity MCP App sidebar plugin
├── apps/
│   └── desktop-pet/            # Kivo Desktop (Electron + React + Vite singlefile + electron-builder)
├── skins/                      # Custom Avatar Skin API examples
└── deploy/                     # Production multi-stage Dockerfile & docker-compose.yml
```

---

## Quick Start

Requires **Node.js 20+** (tested on Node.js 22 & 24).

```bash
# 1. Install dependencies & build all packages
npm install
npm run build

# 2. Run all automated tests
npm test

# 3. Launch Kivo Desktop (auto-starts hidden Cloud + Local Daemon + Floating Pet + Studio)
npm run dev:pet
```

### Self-Host Cloud Control Plane (Docker)

```bash
cp deploy/.env.example deploy/.env
# Edit deploy/.env to set KIVO_CLOUD_TOKEN (and optional KIVO_CONSOLE_TOKEN)
docker compose -f deploy/docker-compose.yml up -d --build
```

Then open `http://<your-server>:4730/` in any browser, and pair any Windows / macOS / Linux machine using the one-click command in **Devices**.

### Build Windows Installer / Portable `.exe`

```bash
npm run package:win
```

---

## License

[MIT](./LICENSE) © 2026 NineSense9
