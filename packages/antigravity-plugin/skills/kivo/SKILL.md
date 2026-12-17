---
name: kivo
description: Open and operate the Kivo multi-machine AI agent control plane inside Antigravity to monitor and orchestrate Antigravity, DSH, Codex, and WorkBuddy sessions, approvals, permissions, and voice calls.
---

# Kivo Control Plane

Use the Kivo MCP server tools (`kivo_open_console`, `kivo_get_state`, `kivo_dispatch_task`) when the user wants to inspect or orchestrate their local or multi-machine AI agents:

- Call `kivo_open_console` to open the Kivo minimalist orb & control plane UI in the Antigravity side pane (`aux_pane`) or global sidebar view.
- Call `kivo_get_state` (`scope: "local"` or `"cloud"`) to inspect online machines, discovered adapters (`Antigravity`, `DSH`, `Codex`, `WorkBuddy`), active sessions, and pending approvals.
- Call `kivo_dispatch_task` to route a task to a specific machine and agent through Kivo's user-configured permission engine.
