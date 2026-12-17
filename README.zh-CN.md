# Kivo

> **平时安静极简、用时统管全局的多机多 Agent 调度台与轻量桌宠。**  
> 跨设备统一管理 **Antigravity**、**DSH (DeepSeek Harness)**、**Codex**、**WorkBuddy** —— 支持自定义形象皮肤、自定义权限分级、多机云端同步、飞书/企微/TG 交互、大事件邮件告警以及接普通 DeepSeek API 也能流畅通话的实时语音引擎。

[English](./README.md) · [核心架构文档](./docs/ARCHITECTURE.md)

![Kivo Agent 工作室](./docs/screenshots/overview.png)

| Agent 详情：实时步骤、任务计划与 tok/s | 干不同的活，有不同的像素动画 |
| --- | --- |
| ![Agent 详情](./docs/screenshots/agent_antigravity.png) | ![像素动画](./docs/screenshots/sprites.png) |

## 亮点

- **Agent 工作室**：每个 Agent 都是坐在工位上的像素小机器人，谁在干活、谁在睡觉、谁在等你批准，一眼看懂。
- **按工作内容切换动画**：写文件→敲笔记本、跑命令→终端、联网搜索→放大镜、读文件→翻书、操控桌面→显示器和鼠标、等审批→举手挥“!”、完成→撚彩纸、出错→冒烟、长时间空闲→Zzz。
- **真实执行时间线**：直接读取各 Agent 的本地日志（Antigravity transcript、Codex rollout `.zst`、DSH 会话日志），展示当前步骤、任务计划、每一次工具调用与真实输出速度（tok/s）。
- **Dot 风格桌面伴侣**：透明置顶的像素桌宠会模仿最忙的那个 Agent 在做的事；单击弹出卡片，可以呼叫、对话、看设备。

---

## 核心特性

- **渐进式披露（Calm UI）**：平时像 Dot / Grok 一样以极简光球静静停靠屏幕角落，有审批/报错/完工时微光提醒；单击即可展开完整多机多 Agent 调度台。
- **自定义皮肤接口（Avatar Skin API）**：默认内置极简呼吸光球，支持自定义 SVG / Lottie / Live2D，并附带兼容 Codex `pet.json` 8×9 精灵表的桥接皮肤。
- **多机在线感知与离线队列**：每台机器运行 `@kivo/daemon`，主动向自托管 `@kivo/cloud` 建立 WSS 长连接心跳；离线自动排队任务，一上线自动增量同步与拉取执行。
- **L1 监控 + L2 远程派活**：通过开放的 `Agent Adapter Protocol` 首发适配 Antigravity、DSH、Codex、WorkBuddy，统一状态机与审批流。
- **用户自定义权限矩阵**：内置 `Observer`（只读）/ `Co-Pilot`（半托管）/ `Autopilot`（全托管）三档预设 + `机器 × Agent × 动作 × 路径` 细粒度规则，云端与本地双端独立校验。
- **BYOK 多协议模型接入**：用户可自由添加任意大模型 API 并自选协议（`openai-chat` / `openai-responses` / `anthropic-messages` / `gemini-generate` / `ollama-native`），不绑定单一模型厂商。
- **100% 脱离大厂 IM**：不依赖飞书/企业微信，自带独立文字对话 + 实时语音通话 + 开源轻量推送（`ntfy` / `Bark`）+ 大事件邮件告警（移动端与 iOS「添加到主屏幕」PWA 规划在后续阶段）。
- **双前端形态**：支持独立桌面悬浮伴侣（`apps/desktop-pet`）与 Antigravity 内嵌 MCP App 侧边栏插件（`packages/antigravity-plugin`）。

---

## 快速开始

环境要求：**Node.js 20+**（已在 Node.js 24 验证）。

```bash
# 1. 安装依赖
npm install

# 2. 编译所有模块
npm run build

# 3. 运行单元测试与集成测试
npm test

# 4. 启动本地节点守护进程（自动探测本机 Antigravity / DSH / Codex / WorkBuddy）
npm run dev:daemon

# 5. （可选）启动云端总控服务（默认监听 4730）
npm run dev:cloud

# 6. 启动 Agent 工作室网页（默认监听 4725）
npm run dev:ui

# 7. 或启动桌面伴侣（像素桌宠 + Agent 工作室窗口）
npm run dev:pet
```

完整设计与路线图请查阅 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。
