# Kivo

[0.8.0 本地复核版使用边界](./docs/review-080.md) · 主对话本地全文与跨机上下文分离，Skill Hub 撤销前检查备份与现有文件，语音按事件计时。原生桌面操作要求执行端显示悬浮提示。本轮只做本地隔离验证。

[0.6.2 本地候选使用说明](./docs/usage-062.md) · 全新 Skill Hub 支持本机 Agent 目录与指定盘符只读扫描、完整目录 SHA-256 去重、同名异版冲突比对、独立托管仓与多 Agent 矩阵预览/同步/回滚；新增长期「用户备忘录」与跨设备按版本合并同步（换底层模型不失忆，敏感凭据双重脱敏）；内置 4 套 SIL OFL 1.1 正版开源离线字体（现代无衬线 / 书卷衬线 / 清润人文 / 等宽极客，零第三方产品名）；全面替换 Windows 原生更新框为自研主题适配 `UpdateModal`，升级分层卡片质感完全访问风险弹窗；同账号多设备额度统一、侧栏收起蜂巢并翻新 Hive 视觉、Agents 折叠与执行时间线滚屏防跳动。当前停在本地隔离候选验收，尚未发布。

[0.6.1 本地候选使用说明](./docs/usage-061.md) · 跨月 Codex 会话按文件增长和事件识别活动，工作室与会话库支持时间、用量和估算费用排序。文件中心移到侧栏，外观可选四套字体。权限切换保留两端各自的规则，完全访问需再次确认。总管能压缩上下文、切换本机对话。会话在本机明文保存。本轮仅作隔离验收。

[0.6.0 使用说明](./docs/usage-060.md) · 记住设备与项目，按能力和负载比较可用组合，先生成草稿再逐项审批。新增单次 Codex 轻量模式、工具失败归因、文件传输挑战捎带与一键脱敏诊断。仅完成本地隔离验收，尚未发布。

[0.5.12 使用说明](./docs/usage-0512.md) · 主动取回在批准后独立计时，支持暂停、复核续传与撤权恢复。任务详情展示阶段和命令间隔，审批记录可展开原文。[0.5.11 使用说明](./docs/usage-0511.md)。

> **平时安静极简、用时统管全局的多机多 Agent 调度台与轻量桌宠。**  
> 跨设备统一管理 **Antigravity**、**DeepSeek Harness (DSH)**、**Codex**、**Claude Code**、**Cursor**、**WorkBuddy** —— 支持像素工位、子代理坐排敲键盘办公区、实时额度与 `tok/s`、流式自然语言派活、低延迟免提语音通话、自定义双端权限矩阵，且 100% 脱离大厂 IM 绑定。

[English](./README.md) · [0.5.10 本地副本、报告预览与执行进度](./docs/usage-0510.md) · [0.5.9 文件重新授权、自动取回与执行回执](./docs/usage-059.md) · [0.5.8 历史对账、执行进度与 ZIP 清单](./docs/usage-058.md) · [0.5.7 用量补录、调度推荐和批量取回](./docs/usage-057.md) · [0.5.6 调度、文件中心与用量对账](./docs/usage-056.md) · [交付文件与用量统计](./docs/delivery-055.md) · [核心架构文档](./docs/ARCHITECTURE.md) · [Docker 一键云端部署](./deploy/docker-compose.yml)

![Kivo Agent 工作室](./docs/screenshots/overview.png)

| 子代理坐排敲键盘办公区 | 实时步骤、计划、剩余额度与 tok/s |
| --- | --- |
| ![子代理坐排办公区](./docs/screenshots/subagent_office.png) | ![Agent 详情](./docs/screenshots/agent_antigravity.png) |

| 任务派发台与权限预检 | Dot 风格悬浮桌宠与语音呼叫 |
| --- | --- |
| ![任务派发台](./docs/screenshots/dispatch.png) | ![悬浮伴侣卡片](./docs/screenshots/popover.png) |

---

## v0.4.0 核心亮点

- **Agent 像素工作室 + 效率分析**：每个 Agent 坐在独立工位上，按当前工作内容自动切换像素动画（写代码、跑终端、搜资料、读文档、操控桌面、等审批、完成彩带、报错冒烟、空闲 Zzz），并实时汇总各 Agent 输出 Token、活跃会话与峰值速度。
- **子代理坐排办公区**：当 Antigravity（`invoke_subagent` / `swarm`）、Codex（`spawn_agent`）或 Claude Code（`Task`）开启多个子代理时，自动在连续像素办公桌前排开对应数量的机器人同步敲键盘干活。
- **六大主流 Agent 适配器**：
  - **Antigravity**：实时日志/计划/子代理/剩余额度监控 + L2 远程派活
  - **DeepSeek Harness (DSH)**：实时会话监控 + L2 CLI 远程派活
  - **Codex**：`.zst` 实时滚动解析、每周额度、子代理监控 + 自动探测内置 CLI 远程派活
  - **Claude Code**：`~/.claude/projects` JSONL 日志解析、`Task` 子代理监控 + 无头派活与中止
  - **Cursor**：`workspaceStorage` 活跃工作区监听、一键切窗 + `cursor-agent` 派活
  - **WorkBuddy**：PID + 心跳状态监控、中止、切窗与 Webhook Hook 接入
- **真·低延迟语音通话 & 自然语言控场**：
  - **BYOK 多协议大脑**：自带 API Key 支持 5 种协议（`openai-chat` / `openai-responses` / `anthropic-messages` / `gemini-generate` / `ollama-native`），持久化在 `~/.kivo/cloud-config.json`（永不写入仓库），接 DeepSeek 首字延迟 ~220 ms。
  - **免提 VAD + 按住空格对讲**：Electron 原生 16 kHz WAV 录音 + 自动静音断句，Windows 开箱即用离线中文识别（免 Key），也可一键切换 **硅基流动 SenseVoice / Groq Whisper / OpenAI Whisper / 本地 FunASR**。
  - **流式预取神经 TTS**：支持 **硅基流动 CosyVoice2 / OpenAI TTS / 本地 Kokoro-FastAPI**（失败自动回退系统语音），支持随时点击打断插话。
  - **对话内直接派活与审批**：流式逐字输出，直接说「让 Codex 在 `D:\Kivo` 跑一下单测」即可触发受云端 + 本机双层权限策略约束的真实派发与回执展示。
- **桌面常驻体验**：60fps 呼吸感白团子形象、`Alt+K` 全局随时唤出、托盘常驻与关闭最小化到托盘、开机自启开关、Windows 原生审批/报错桌面通知、原生文件夹选择器、会话快捷控制（打开目录 / 切窗 / 快速追问 / 中止任务）。
- **多机同步与一键云端部署**：`@kivo/cloud` 同端口同时提供多机 WSS 网关（`/ws/node`）、离线任务排队、独立告警通道（`ntfy` / `Bark` / `Resend 邮件` / `Webhook`）与内置托管 Web 控制台（`GET /`）。

---

## 快速开始

环境要求：**Node.js 20+**（已在 Node.js 22 / 24 验证）。

```bash
# 1. 安装依赖并全量编译
npm install
npm run build

# 2. 运行全部自动化测试
npm test

# 3. 一键启动桌面端（自动拉起隐藏云端 + 本机节点 + 桌宠 + Agent 工作室）
npm run dev:pet
```

### VPS / 服务器一键 Docker 自托管云端

```bash
cp deploy/.env.example deploy/.env
# 按需填写 KIVO_CLOUD_TOKEN（多机配对密钥）和可选 KIVO_CONSOLE_TOKEN
docker compose -f deploy/docker-compose.yml up -d --build
```

部署完成后直接浏览器访问 `http://<服务器地址>:4730/` 即可查看全部在线设备，并在「设备与多机部署」页复制 Windows / macOS / Linux 一键上线命令。

### 打包 Windows 安装包 / 绿色单文件版

```bash
npm run package:win
```

---

## 开源协议

[MIT](./LICENSE) © 2026 NineSense9
