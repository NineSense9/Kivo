# Kivo — 多机多 Agent 统一调度台与轻量桌宠核心架构设计文档

> **项目名称**：`Kivo`  
> **文档版本**：v0.1 Draft  
> **定位**：厂商中立（Vendor-Neutral）、Local-First、可自托管云端、支持多机多 Agent 调度（L1 监控 + L2 派活）、极简可换肤桌宠、可自定义权限分级与低成本实时语音通话的个人 Agent 控制面。

---

## 1. 产品愿景与设计原则

1. **渐进式披露（Calm UI / Progressive Disclosure）**
   - 平时以极简悬浮形象（类似 Dot / Grok 的极简光球或几何小机器人）静静停靠在屏幕角落，不打扰视线。
   - 有事件（等待审批、任务完成、报错）时通过颜色、微动效或极简气泡提醒；点击或快捷键唤出完整的多机多 Agent 调度台。
   - 所有高阶能力（多机路由、权限矩阵、语音通话、日志流、邮件告警）均做到**平时隐形、用时即得**。
2. **Local-First，Cloud-Enhanced**
   - 不连云端时，单机可完整运行本地监控、本地派活、桌宠与 Antigravity 插件。
   - 接入自托管云端后，解锁多机上线感知、跨机同步、离线任务队列、IM 远程对话、邮件大事件告警与实时语音通话。
3. **开放协议与双扩展口**
   - **Agent Adapter Protocol**：标准化多 Agent 接入，首发支持 `Antigravity`、`DSH (DeepSeek Harness)`、`Codex`、`WorkBuddy`，后续通过插件轻松扩展 `Claude Code`、`Cursor`、`OpenCode` 等。
   - **Avatar Skin API**：默认内置极简几何光球/机器人，对外暴露极简状态订阅接口，支持社区接入自定义 SVG、Lottie、Live2D 或 Codex `pet.json` 精灵图。
4. **BYOK 与用户主权安全**
   - 全部模型与语音服务均支持用户自带 API Key（包括高性价比文本模型如 DeepSeek），也可切换本地免费组件。
   - 权限分级完全由用户自定义，并采用**云端 + 本地双端校验**，云端不可越权突破本机安全底线。

---

## 2. 总体系统架构（B + C 混合多机拓扑）

```mermaid
flowchart LR
  subgraph Cloud["云端控制面 (自托管 2C2G 轻量云 / Docker)"]
    Gateway["Device Gateway (WSS 心跳 / 同步 / 离线队列)"]
    Brain["Cloud Brain (BYOK LLM + Tool Calling + 规则引擎)"]
    Voice["Voice Engine (流式级联 DeepSeek / 原生 Realtime)"]
    IM["独立轻量推送 (ntfy / Bark / 可选 Webhook)"]
    Mail["邮件告警 (Resend / SMTP)"]
    WebUI["独立控制台与对话/语音页 (后续扩展 iOS PWA)"]
    CloudDB["PostgreSQL / SQLite (状态快照 / 审计 / 规则)"]

    Gateway <--> Brain
    Brain <--> CloudDB
    Voice <--> Brain
    IM <--> Brain
    WebUI <--> Voice
    WebUI <--> Brain
    Brain --> Mail
  end

  subgraph NodeA["机器 A (主力 Windows 台式机)"]
    DaemonA["Local Node Daemon (本地 Hub + 本地权限闸门)"]
    PetA["独立极简桌宠 / 调度台 (Tauri v2)"]
    PluginA["Antigravity MCP App 侧边栏插件"]
    A1["Antigravity Adapter"]
    A2["DSH Adapter"]
    A3["Codex Adapter"]
    A4["WorkBuddy Adapter"]

    DaemonA <--> PetA
    DaemonA <--> PluginA
    DaemonA <--> A1
    DaemonA <--> A2
    DaemonA <--> A3
    DaemonA <--> A4
  end

  subgraph NodeB["机器 B (笔记本 / 实验室主机 / 云开发机)"]
    DaemonB["Local Node Daemon"]
    PetB["独立极简桌宠 (可选)"]
    B1["Codex / DSH / Claude Code Adapters"]

    DaemonB <--> PetB
    DaemonB <--> B1
  end

  DaemonA -- "主动 WSS 长连接 (TLS + Device Token)" --> Gateway
  DaemonB -- "主动 WSS 长连接 (TLS + Device Token)" --> Gateway
```

### 三层核心实体模型

```mermaid
erDiagram
  USER ||--o{ MACHINE_NODE : owns
  MACHINE_NODE ||--o{ AGENT_INSTANCE : hosts
  AGENT_INSTANCE ||--o{ AGENT_SESSION : runs
  AGENT_SESSION ||--o{ SESSION_EVENT : emits
  MACHINE_NODE ||--o{ OFFLINE_TASK : queues
  USER ||--o{ PERMISSION_RULE : configures

  MACHINE_NODE {
    string node_id PK
    string display_name
    string os_platform
    string status
    datetime last_heartbeat_at
    json capabilities
    json tags
  }

  AGENT_INSTANCE {
    string instance_id PK
    string node_id FK
    string adapter_type
    string version
    json supported_levels
    string health_status
  }

  AGENT_SESSION {
    string session_id PK
    string instance_id FK
    string title
    string workspace_path
    string state
    string summary
    datetime updated_at
  }

  PERMISSION_RULE {
    string rule_id PK
    string scope_node
    string scope_agent
    string action_class
    string path_glob
    string decision
  }
```

---

## 3. 核心模块设计

### 3.1 本地执行节点：`Local Node Daemon`

运行在每一台用户的电脑上（支持开机自启、单二进制或轻量 Node/Rust 守护进程），负责本地所有脏活累活：

- **本地 API 服务（`127.0.0.1:PORT`）**：供本机桌宠客户端、Antigravity MCP App 插件以及本地 CLI 订阅实时状态与发送指令。
- **自动发现（Auto-Discovery）**：启动时自动探测本机已安装的 `Antigravity`、`DSH`、`Codex`、`WorkBuddy`（及可扩展的 `Claude Code` 等），生成设备能力清单 `capabilities`。
- **云端上行通道（Cloud Uplink）**：
  - 本地主动发起 **WSS 长连接**（无需公网 IP、穿透家庭/校园/公司 NAT），每 10–15 秒发送心跳包。
  - **断线重连与增量同步**：本地维护单调递增事件游标 `seq`，重连后自动执行 `sync_since(last_acked_seq)` 将离线期间的会话摘要与状态变更同步到云端，并拉取云端缓存的 `OFFLINE_TASK` 离线指令队列。
  - **按需详情拉取（On-Demand RPC）**：平时只同步轻量状态与摘要（百字节级）；用户在云端或手机想看某会话完整日志或 Diff 时，由云端向对应节点发起 RPC 实时抓取。
- **本地权限最终闸门（Local Policy Enforcer）**：即使指令来自云端，落地执行前必须在本地再次校验 `local-policy.yaml`，防止云端凭据泄露导致本机被越权破坏。

---

### 3.2 开放协议：`Agent Adapter Protocol`

为了避免不同 Agent 更新导致整个系统大改，所有 Agent 都通过统一 Adapter 接口接入。

#### 统一状态机

```mermaid
stateDiagram-v2
  [*] --> offline
  offline --> idle : "进程/服务就绪"
  idle --> thinking : "收到任务或提示词"
  thinking --> running : "执行工具或命令"
  running --> waiting_approval : "命中权限审批或人工确认"
  waiting_approval --> running : "审批通过"
  waiting_approval --> paused : "审批拒绝或超时挂起"
  running --> done : "任务正常完成"
  running --> error : "运行异常或重试耗尽"
  done --> idle : "用户已读或归档"
  error --> idle : "已处理"
  paused --> idle : "已取消"
```

#### 标准 Adapter 接口（TypeScript 协议草案）

```ts
export type AgentState =
  | "offline"
  | "idle"
  | "thinking"
  | "running"
  | "waiting_approval"
  | "paused"
  | "done"
  | "error";

export interface AdapterCapabilities {
  l1Watch: boolean;        // 是否支持实时状态监控
  l2Dispatch: boolean;     // 是否支持新建/派发任务
  l2Approve: boolean;      // 是否支持远程通过/拒绝审批
  l2Abort: boolean;        // 是否支持中止运行中任务
  l2FocusWindow: boolean;  // 是否支持一键唤起对应桌面窗口
}

export interface AgentAdapter {
  readonly type: "antigravity" | "dsh" | "codex" | "workbuddy" | string;
  discover(): Promise<{ installed: boolean; version?: string; capabilities: AdapterCapabilities }>;
  listSessions(): Promise<AgentSessionSnapshot[]>;
  subscribe(onEvent: (event: AgentEvent) => void): () => void;
  dispatchTask?(req: DispatchTaskRequest): Promise<{ sessionId: string }>;
  respondApproval?(approvalId: string, allow: boolean, reason?: string): Promise<void>;
  abortSession?(sessionId: string): Promise<void>;
  focusSession?(sessionId: string): Promise<void>;
}
```

#### 首发 4 个 Agent 的适配策略

| Agent | L1 监控实现方式 | L2 派活与控制实现方式 | 备注与边界 |
| --- | --- | --- | --- |
| **Antigravity** | 本地 `ConversationService` HTTP API 轮询/订阅 + Hooks 事件 | 直接调 `CreateConversation` 下发 Prompt、管理标签/归档 | 官方本地 HTTP 协议清晰，L1+L2 完整支持 |
| **DSH** (`DeepSeek Harness`) | 编写轻量 Cordis 上报插件（监听生命周期 Hook 推本地 Webhook）+ 会话日志 | 调用 `dsh` CLI 或通过 Cordis 插件暴露本地 RPC | 开源模块化，适配最灵活，L1+L2 完整支持 |
| **Codex** | Hooks 回调 + 本地会话目录监听 | 通过 `codex` CLI / 本地会话接口创建与中断任务 | 社区规范成熟，L1+L2 完整支持 |
| **WorkBuddy** | Hooks（`SessionStart` / `PreInvocation` / `PermissionRequest`）+ 本地会话文件监听 | 一键唤起窗口；若无开放 CLI/RPC，L2 派活可选降级为“桌面提醒”或亮屏解锁时走 `dsh-cua` 桥接 | 避免强依赖脆弱 GUI 模拟，保持优雅降级 |

---

### 3.3 双前端形态（方案 B + C）

两个前端共享同一个 `Local Node Daemon` 数据源，不重复造轮子：

1. **独立极简桌宠与悬浮调度台（Tauri v2 + React + TypeScript）**
   - **默认折叠态（36px–56px 透明置顶悬浮窗）**：
     - 默认内置类似 Dot / Grok 的**极简光球 / 几何小机器人**：无多余装饰，靠柔和呼吸、外环节点光点（反映在线机器数与忙碌数）、颜色脉冲（青=运行中、琥珀=等审批、红=报错）表达全部状态。
     - **自定义形象接口（Avatar Skin API）**：允许用户通过本地目录加载自定义皮肤包（`skin.json` + HTML/SVG/Lottie/Live2D，或直接兼容 Codex `pet.json` 8×9 精灵表），皮肤只需消费标准状态对象 `{ aggregateState, activeNodes, alertCount, voiceAmplitude }`。
   - **点击展开态（渐进式调度面板）**：
     - 顶部：多机在线胶囊条（可按机器筛选：全部 / 家里台式机 / 笔记本 / 云端）。
     - 中部：运行中任务与待审批卡片（一键批准/拒绝、查看摘要、点击跳转对应本地窗口）。
     - 底部：统一派活输入框（支持指定“哪台机器 + 哪个 Agent”或让大脑自动路由）+ 一键发起“语音通话”按钮。
2. **Antigravity 内嵌插件（MCP App）**
   - 通过 Antigravity 原生 MCP App（声明 `aux_pane` 侧边栏入口与 `global` 左侧全局入口）复用同一套 Web 控制台 UI。
   - 无需额外启动桌宠窗口，在 Antigravity 内就能顺手查看其它机器和其他 Agent 的进度并相互派活。

---

### 3.4 云端控制面：`Cloud Control Plane`

使用 Docker Compose 单机部署（2核2G 轻量云服务器即可稳定承载个人多机集群）：

- **Device Gateway**：维护多机 WSS 连接表、设备鉴权、路由分发、离线任务持久化队列。
- **Cloud Orchestrator Brain（BYOK）**：
  - 用户可自由填入 DeepSeek / OpenAI / Gemini / Anthropic / OpenAI-Compatible API Key。
  - 内置工具集：`list_nodes`、`list_sessions`、`get_session_detail`、`dispatch_task(node, agent, prompt)`、`approve_action`、`broadcast_task`、`send_email`。
  - 支持多机路由策略：显式指定主机（`node="home-pc"`）、按标签路由（`tag="gpu"`）、按能力自动选机（在线且装了目标 Agent）。
- **脱离大厂 IM 的独立交互与告警引擎**：
  - **独立对话与语音通道**：Kivo 内置文字对话（`POST /api/chat`）与流式语音通话（`POST /api/voice/turn`），全部直连用户自选的多协议 BYOK 模型，不绑定飞书/企业微信。
  - **独立轻量推送与邮件**：支持开源自托管 **ntfy**、**Bark**（适合 iOS 强提醒）与 **邮件（Resend / SMTP）** 在重大事件或审批超时时告警；飞书/企微/TG 仅作为可选社区 Webhook 插件。
  - **移动端规划**：PC 端桌面悬浮伴侣与 Antigravity 插件优先落地，移动端及 iOS 浏览器「添加到主屏幕」PWA 放在后续阶段开发。

---

### 3.5 多协议 BYOK 与双模式实时语音通话引擎

Kivo 不绑定任何单一模型厂商：用户可以自由添加多个自定义模型配置，并显式选择接口协议（**`openai-chat`** / **`openai-responses`** / **`anthropic-messages`** / **`gemini-generate`** / **`ollama-native`**），同时支持在两种语音模式间自由切换：

```mermaid
sequenceDiagram
  actor User as "用户 (手机 PWA / 桌宠 WebRTC)"
  participant VAD as "WebRTC AEC + Silero VAD"
  participant ASR as "流式 ASR (FunASR / 火山 / Deepgram)"
  participant LLM as "文本 LLM (DeepSeek deepseek-chat stream)"
  participant Tools as "Cloud Hub Tools (多机状态 / 派活)"
  participant TTS as "流式 TTS (Kokoro / Edge-TTS / CosyVoice)"

  User->>VAD: "持续说话 (全双工音频流)"
  VAD->>ASR: "实时切片音频帧"
  Note over User,TTS: "若用户中途插话, VAD 立刻触发 Barge-in 掐断当前播放"
  ASR-->>LLM: "话音刚落 100-200ms 送出完整文本"
  LLM->>Tools: "按需调用多机查状态或派活工具"
  Tools-->>LLM: "返回结构化结果"
  LLM-->>TTS: "流式首句满 8-15 字即刻切句送出"
  TTS-->>User: "150-300ms 首包音频流开始播放 (总延迟约 0.8-1.5s)"
```

#### 两种语音模式对比

| 维度 | Mode A：全流式级联模式（推荐 · 接 DeepSeek API） | Mode B：原生实时语音模式（极致体验） |
| --- | --- | --- |
| **核心链路** | WebRTC(回声消除) + Silero VAD + 流式 ASR + `deepseek-chat`(流式) + 流式 TTS | 音频直连 Gemini Live API / OpenAI Realtime / 豆包 Realtime |
| **首音开口延迟** | **约 0.8s ～ 1.5s**（接近真人通话） | **约 0.3s ～ 0.6s**（几乎零体感延迟） |
| **随时打断（Barge-in）** | 支持（VAD 检测到人声立刻中止 TTS 音频与当前 LLM 流） | 原生支持 |
| **成本估算** | 极低（ASR/TTS 可选开源本地免费跑，仅付 DeepSeek 文本 Token，**每小时几分到几毛钱**） | 较高（按实时音频分钟计费，适合短时高频对话） |
| **关键工程细节** | 必须选用**非思考快首字模型**（如 `deepseek-chat`）当语音前台；Prompt 约束输出口语短句、禁输出 Markdown 符号；复杂推理/代码任务通过 Tool Calling 异步委派给后台模型或本地 Agent | 直接配置对应 Provider 的 Realtime API Key 与 WebRTC/WS 桥接即可 |

> **防误烧费机制**：默认采用“按需接通 + 静默超时自动挂断（如 90 秒无语音自动休眠）”，不会在后台无意义空转计费。

---

### 3.6 用户自定义权限分级与安全体系

权限配置持久化在本地与云端，支持**三档一键预设 + 细粒度规则矩阵**，按 `机器 × Agent × 动作类别 × 路径/命令模式` 自由组合：

| 预设档位 | 默认行为 | 典型适用场景 |
| --- | --- | --- |
| **Tier 0 · Observer（只读观察）** | 仅允许查在线状态、读摘要与日志、发通知/邮件；禁止任何写入与派活 | 刚接入新机器、共享或敏感工作机 |
| **Tier 1 · Co-Pilot（半托管 · 推荐默认）** | 允许只读与白名单目录内的常规任务派发；涉及删除文件、`git push`、安装依赖、跨机执行、CUA 操盘桌面、高额消耗一律拦截并推送审批 | 日常主力开发机 |
| **Tier 2 · Autopilot（全托管）** | 白名单工作区内全自动放行，仅拦截用户自定义的硬性黑名单（如 `rm -rf`、`git push --force`、支付/密码类窗口） | 隔离实验机、专用自动化测试节点 |

#### 审批升级链与纵深防御
1. **双端校验**：云端先做权限判定；本地 Daemon 收到指令后，**再依据本地 `policy.yaml` 独立复核一遍**，本地拒绝优先级永远高于云端。
2. **审批超时升级**：本地桌宠弹窗审批若超过用户设定的时间（如 3 分钟未响应）→ 自动推送到 IM（飞书/企微/TG）带“批准/拒绝”按钮 → 若为高优先级大事件再触发邮件或强提醒。
3. **审计日志**：每一条跨机指令、审批人、来源渠道（桌宠/IM/语音）、执行结果全部落库可回溯。

---

## 4. 技术栈与 Monorepo 目录规划

推荐采用 **TypeScript 为主 + Tauri v2 (Rust 外壳)** 的 Monorepo，降低社区贡献门槛（前端、Node、插件、MCP 全部统一 TS 类型共享）：

```text
kivo/
├── packages/
│   ├── protocol/               # @kivo/protocol：Event / Command / Adapter / Policy / Skin 协议
│   ├── local-daemon/           # @kivo/daemon：本地核心守护进程（自动发现、Adapter 管理、WSS 上行、本地权限闸门）
│   ├── adapters/
│   │   ├── antigravity/        # @kivo/adapter-antigravity：ConversationService + Hooks 适配器
│   │   ├── dsh/                # @kivo/adapter-dsh：DeepSeek Harness Cordis 插件 + CLI 适配器
│   │   ├── codex/              # @kivo/adapter-codex：Codex Hooks + CLI 适配器
│   │   └── workbuddy/          # @kivo/adapter-workbuddy：WorkBuddy Hooks + 会话监听适配器
│   ├── cloud-server/           # @kivo/cloud：云端控制面（WSS 网关、多机路由、离线队列、IM/邮件、Cloud Brain）
│   ├── voice-engine/           # @kivo/voice：双模式语音引擎（Mode A 流式级联 DeepSeek / Mode B Realtime）
│   └── antigravity-plugin/     # @kivo/antigravity-plugin：Antigravity MCP App 插件包（aux_pane + global 入口）
├── apps/
│   ├── desktop-pet/            # Kivo Desktop：Tauri v2 跨平台独立极简桌宠 + 悬浮多机调度台
│   └── web-console/            # Kivo Web / PWA：手机/浏览器远程调度台 + WebRTC 实时语音通话页
├── skins/
│   ├── default-orb/            # 默认 Dot/Grok 风格极简光球皮肤
│   └── codex-sprite-bridge/    # 兼容 Codex 8x9 pet.json 精灵表的示例皮肤插件
├── deploy/
│   └── docker-compose.yml      # 云端控制面 + 可选语音服务一键部署
└── docs/
    └── ARCHITECTURE.md         # 本文档
```

---

## 5. 分阶段演进路线（防烂尾 MVP 节奏）

| 阶段 | 核心目标 | 验收标准（可演示成果） |
| --- | --- | --- |
| **Phase 1 · 本地闭环（MVP）** | `protocol` + `local-daemon` + 首发 2–4 个本地 Adapter + 默认极简光球 `desktop-pet`（含自定义皮肤接口） | 单机自动识别本机 Agent；桌宠安静悬浮，状态切换顺滑；展开面板可看全部状态、一键派活、配置三档权限 |
| **Phase 2 · Antigravity 插件与多机上云** | `cloud-server` + WSS 心跳同步 + 离线队列 + `antigravity-plugin` (MCP App) | 2 台以上机子同时上线互看；断网重连增量同步；Antigravity 侧边栏与独立桌宠数据实时一致 |
| **Phase 3 · 消息与邮件管家** | 接入飞书/企微/TG 双向对话 + 规则触发邮件 + 审批超时升级链 | 出门在手机 IM 查多机进度、远程派活、批复权限，大事件自动收邮件 |
| **Phase 4 · 低成本实时语音通话** | `voice-engine`（优先打通 Mode A：WebRTC + VAD + 流式 ASR + DeepSeek + 流式 TTS，再补 Mode B Realtime） | 手机 PWA / 桌宠点击“通话”，接 DeepSeek API 实现约 1 秒延迟、可随时打断的多机语音指挥 |
| **Phase 5 · 开源打磨与社区生态** | 一键安装器 / `npx` 快速引导、Adapter 开发文档、皮肤商店规范、30 秒爆款演示视频 | 新用户 3 分钟内完成安装并跑通首台机器接入，开放社区 PR 贡献新 Adapter 与新皮肤 |
