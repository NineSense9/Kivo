# Kivo

> **Calm multi-machine AI agent control plane & minimalist desktop companion.**  
> Orchestrate **Antigravity**, **DSH (DeepSeek Harness)**, **Codex**, and **WorkBuddy** across multiple devices — with progressive-disclosure UI, custom skins, user-defined permission tiers, cloud sync, IM/email alerts, and low-cost real-time voice calls.

[简体中文](./README.zh-CN.md) · [Architecture](./docs/ARCHITECTURE.md)

![Kivo Agent Studio](./docs/screenshots/overview.png)

| Agent detail: live steps, plan & tok/s | Every job has its own pixel animation |
| --- | --- |
| ![Agent detail](./docs/screenshots/agent_antigravity.png) | ![Pixel animations](./docs/screenshots/sprites.png) |

---

## Highlights

- **Agent Studio**: every agent is a little pixel robot at its desk. You can see at a glance who is working, sleeping, or waiting for you.
- **Job-aware pixel animations**: writing files → typing on a laptop, running commands → a terminal, web search → a magnifier, reading → a book, desktop control → a monitor & cursor, approval → waving with a "!", done → confetti, errors → smoke, idle for long → Zzz.
- **Real execution timeline**: Kivo reads each agent's local logs (Antigravity transcript, Codex rollout `.zst`, DSH session log) to show the current step, the task plan, every tool call and the real output speed (tok/s).
- **Dot-style desktop companion**: a transparent always-on-top pet that mirrors what your busiest agent is doing, with a click-open card for calls, chat and devices.

---

## Why Kivo?

Modern AI workflows rarely live inside one tool or one machine. You might run Antigravity on your workstation, Codex on a laptop, DeepSeek Harness (`dsh`) on a lab server, and WorkBuddy for office tasks — each with its own approval popups, session logs, and terminal tabs.

**Kivo** unifies them into a **vendor-neutral, Local-First, Cloud-Enhanced** control plane:

- **Calm by default, powerful on demand**: Rests quietly in the corner as a minimalist breathing orb (inspired by Dot / Grok), with an open **Avatar Skin API** (SVG, Lottie, Live2D, or Codex `pet.json` sprite sheets). Click to expand the full multi-machine orchestrator.
- **Multi-Machine & Offline-Resilient**: Every machine runs `@kivo/daemon` and maintains an outbound WSS heartbeat to `@kivo/cloud`. Online/offline state syncs automatically; commands for sleeping machines queue until wake-up.
- **L1 Monitoring + L2 Orchestration**: Unified state machine (`offline | idle | thinking | running | waiting_approval | paused | done | error`), live approvals, window focus, and remote task dispatch via pluggable adapters.
- **User-Defined Permission Matrix**: Three built-in tiers (`Observer` / `Co-Pilot` / `Autopilot`) plus fine-grained `Machine × Agent × Action × Path` rules, enforced on **both** cloud and local node (defense-in-depth).
- **Multi-Protocol BYOK Model Registry**: Plug in **any** LLM API key and pick the exact protocol you want (`openai-chat`, `openai-responses`, `anthropic-messages`, `gemini-generate`, or `ollama-native`).
- **Zero Big-Tech IM Lock-in**: Built-in standalone chat + real-time voice + self-hosted push alerts (`ntfy` / `Bark`) + major-event email alerts (mobile / iOS Add-to-Home-Screen PWA planned for a later phase).
- **Dual Frontend**: Standalone floating desktop companion (`apps/desktop-pet`) **and** native Antigravity MCP App sidebar plugin (`packages/antigravity-plugin`) backed by the same local hub.

---

## Architecture Overview

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full topology diagrams, entity model, Adapter Protocol, dual-mode voice sequence, and roadmap.

```text
kivo/
├── packages/
│   ├── protocol/               # @kivo/protocol — schemas, state machine, policy engine, skin API
│   ├── adapters/
│   │   ├── antigravity/        # @kivo/adapter-antigravity (ConversationService + brain dir)
│   │   ├── dsh/                # @kivo/adapter-dsh (DeepSeek Harness sessions + CLI)
│   │   ├── codex/              # @kivo/adapter-codex (session_index + CLI + hooks)
│   │   └── workbuddy/          # @kivo/adapter-workbuddy (live PID/heartbeat sessions + hooks)
│   ├── local-daemon/           # @kivo/daemon — local HTTP/WS hub, policy enforcer, cloud uplink
│   ├── cloud-server/           # @kivo/cloud — multi-node WSS gateway, offline queue, IM/email, BYOK brain
│   ├── voice-engine/           # @kivo/voice — DeepSeek cascaded streaming + native realtime voice
│   └── antigravity-plugin/     # @kivo/antigravity-plugin — Antigravity MCP App (aux_pane + global)
├── apps/
│   └── desktop-pet/            # Kivo Desktop / Web Console — minimalist orb + multi-machine control plane
├── skins/
│   ├── default-orb/            # Default Dot/Grok-inspired minimalist breathing orb skin
│   └── codex-sprite-bridge/    # Bridge skin for Codex 8x9 pet.json sprite atlases
└── deploy/
    └── docker-compose.yml      # Self-hosted cloud control plane deployment
```

---

## Quick Start

Requires **Node.js 20+** (tested on Node.js 24).

```bash
# 1. Install dependencies
npm install

# 2. Build all workspace packages
npm run build

# 3. Run automated tests
npm test

# 4. Start the local node daemon (auto-discovers Antigravity / DSH / Codex / WorkBuddy)
npm run dev:daemon

# 5. (Optional) Start the cloud control plane locally on :4730
npm run dev:cloud

# 6. Start the Agent Studio UI on :4725 (browser)
npm run dev:ui

# 7. Or run the desktop companion (floating pixel pet + Agent Studio window)
npm run dev:pet
```

---

## License

[MIT](./LICENSE) © 2026 NineSense9
