# Kivo

> **平时安静极简、用时统管全局的多机多 Agent 调度总管、全双工语音助手与受控桌面自动化伴侣。**
>
> 跨设备统一调度 **Antigravity**、**DeepSeek Harness (DSH)**、**Codex**、**Claude Code**、**Cursor**、**WorkBuddy** —— 内置云端双引擎全双工实时语音通话、后台零抢鼠 L1/L2 混合 Windows 桌面操控（CUA）、跨机同步双时间备忘录与提示词库、全关联设备权限自动同步，且 100% 脱离大厂 IM 绑定。

[English](./README.md) · [v0.8.x 验收范围与桌面控制安全边界](./docs/review-080.md) · [v0.6.2 Skill Hub、备忘录与离线字体说明](./docs/usage-062.md) · [v0.5.12 加密跨机取回会话说明](./docs/usage-0512.md) · [核心架构文档](./docs/ARCHITECTURE.md) · [Docker 一键云端部署](./deploy/docker-compose.yml)

![Kivo Agent 工作室](./docs/screenshots/overview.png)

| 子代理坐排敲键盘办公区 | 实时步骤、计划、剩余额度与 tok/s |
| --- | --- |
| ![子代理坐排办公区](./docs/screenshots/subagent_office.png) | ![Agent 详情](./docs/screenshots/agent_antigravity.png) |

| 任务派发台与权限预检 | Dot 风格悬浮桌宠与语音呼叫 |
| --- | --- |
| ![任务派发台](./docs/screenshots/dispatch.png) | ![悬浮伴侣卡片](./docs/screenshots/popover.png) |

---

## v0.8.5 核心能力

- **应用内热更新「重新检查」互锁修复与窗口顶栏关闭保障热修版（`v0.8.5`）**：
  - 解除 `updates.cjs` 中手动/重试检查更新与用户弹窗决策回调之间的 IPC 同步阻塞，彻底修复在失败弹窗点击「重新检查」后新版本弹窗三颗按钮全部处于禁用态的问题；
  - 为应用内更新弹窗新增右上角 `×` 关闭按钮、`Esc` 快捷键与点击遮罩收起支持，并将主窗口右上角最小化/最大化/关闭（`- / □ / ×`）控制组提升至所有全屏遮罩层之上，任何弹窗状态下均可随时正常关闭或最小化窗口。

- **真实 Coding Agent 异步无残留测智（Dubias 89 模型库）、思考 Token 账本闭环、Codex/DSH MCP 互通与统一 `v2` 低占用机器人形象（`v0.8.4`）**：
  - **防降智能力微基准 + Dubias 89 模型真实指纹（后台异步无残留）**：采用 `HTTP 202` 后台任务化与 2 秒实时进度同步（跨关联设备发起免 240s 代理超时），结合 3 道确定性推理/代码审计/多约束探针与开源 MIT `lmfpd-sdk` 官方 89 模型参考库识别底层真实模型；先将完整回答摘录与采样序列持久化至 `~/.kivo/probes/<probeId>.json`，确认落盘后再自动清理临时测智会话（含守护进程崩溃重启恢复账本，绝不触碰日常会话）。
  - **Antigravity 思考 Token 账本闭环 & Codex / DSH MCP 原子同步**：直读 `conversations/*.db` 与 WAL Protobuf 提取 `thinking_tokens` 并合入近 30 天 SQLite 用量账本（Gemini 系列 100% 覆盖 + 冷启动首帧速填）；Skill Hub MCP 服务互通扩展支持 **Codex `config.toml`** 与 **DeepSeek Harness `cordis.patch.yml`** 的局部无损写入与字节级一键回滚；下线冗余「蜂巢协同」并建立全仓零原生系统弹窗自动化守卫。
  - **三套共用机器人统一升级 `v2`（同屏 20 只 CPU 直降 51%–81%）**：主形象 Kivo 保持纯净 `v1` 团子不变；像素版、矢量版与子代理工位统一为 1.4:1 修长机身 + 三阶明暗 + 耳朵/眼睛/胸灯三区主题色自动适配 + 3 帧状态过渡；像素/工位改为单条 `steps()` 精灵带，矢量版升级为 GPU 合成层（布局耗时 `0%`），并完整接入「减少动态效果」与久待伸懒腰动效。

- **Skill Hub 跨机同步与批量升级、全局规则一键写入及界面精修（`v0.8.3`）**：
  - **Skill Hub 批量工具栏、新版本优先推荐、跨设备拉取与 MCP 互通**：支持全选 / 反选 / 只选未纳管 / Shift 连选、同名异版四级新版优先推荐（`version > 目录更新时间 > 来源层级`）与并排 `SKILL.md` 差异对比、托管包 `可更新` 提醒、跨关联设备 HMAC 鉴权拉取托管 Skill 包并逐字节核验 `SHA-256`，以及 **MCP 服务跨 Agent 原子同步与一键回滚**。
  - **提示词库后台自动上推 & 一键设为 Agent 全局规则**：无需打开提示词页即可在后台自动双向合并同步存量提示词，支持以受控标记块安全写入/回滚 `~/.codex/AGENTS.md`、`~/.claude/CLAUDE.md` 与 `~/.gemini/GEMINI.md`（零破坏手写规则）。
  - **会话精准度与全站视觉对齐**：彻底过滤 Antigravity `tempmediaStorage` 假活跃会话、剥离 Codex 标题上下文包裹段、自动合并 WorkBuddy 时间戳临时目录、全站重绘统一矢量圆角复选框并清零旧版「主控 / 原生确认框」残留。

- **去主控化 · 对等关联设备架构 & 断电换 IP 免泄密自动寻址（`v0.8.2`）**：
  - **零单点故障、无主副机之分**：每台桌面端各自拥有完整独立本机控制面与多对等上行连接池；任意一台电脑关机或休眠，其余电脑 100% 满血运行，绝不卡更新或弹出降级警告。
  - **零明文 HMAC 自动重连、设备中心内联改名与对称加密同步**：局域网 `HMAC-SHA256` 滚动广播包不含任何明文主机名或设备 ID，寝室断电路由器重分 IP 后自动双向寻址重连；设备中心支持本机及任意关联设备一键内联重命名，权限档位、提示词库、用户备忘录、设备名称与 `AES-256-GCM` 加密的大模型/百炼语音配置跨设备双向自动收敛，已有文件取回按发起操作的电脑直接落盘。

- **云端双引擎全双工实时语音通话（零本地重型模型臃肿）**：
  - **原生 Realtime + 全云端级联自动兜底**：支持阿里云百炼 **`Qwen3.8-Omni-Flash-Realtime`** 国内低延迟直连、OpenAI Realtime、Gemini Live 与自定义代理；无 Realtime 渠道时自动无感降级至云端级联（SenseVoice / Whisper + 流式 LLM + 神经 TTS）。
  - **开口投机预取与两阶段语义判停**：常开全双工开口打断，严格执行三权隔离（**打断播报 ≠ 挂断通话 ≠ 取消后台任务**）；用户说话中途自动触发只读投机 RPC 预取（实测工具等待延迟降低 **85.7%**，口头改口自动回滚）。
- **纯自研 L1/L2 混合受控 Windows CUA 引擎（`CuaBridge.exe` 仅 36 KiB）**：
  - **后台优先、零抢物理鼠标**：`--daemon` 常驻管道 + `CacheRequest` 极速控件树读取，优先走 UIA 原生模式与 `PostMessage` 后台输入（零剪贴板 Unicode 注入、聊天框 `Shift+Enter` 防误发、`CF_HDROP` 剪贴板无损恢复）。
  - **双锚点技能图编译 + 4 通道积分图（SAT）`ZNCC × RGB` 视觉重定位**：首次多模态 ReAct 跑通后自动脱敏编译为参数化技能（`cua-skills.json`，绝不落盘用户正文），同工作流二次执行 **0 次 VLM 调用**；配备 L2 像素生效核验（`INPUT_NO_VISUAL_EFFECT`）与出进程前密码框像素级 `REDACTED` 涂黑。
  - **外层屏幕接管灵动胶囊与全局急停**：操控期间在屏幕顶层独立绘制鼠标穿透呼吸边框与「Kivo 正在使用你的电脑」灵动胶囊，支持 `Ctrl+Alt+S` 全局一键急停、跨 Agent 污点晶格拦截与不可逆提交（发送/发布/删除）强制人工确认闸口。
- **跨设备共同记忆、提示词库与全集群权限同步**：
  - **关联设备权限一键同步**：任意已关联电脑切换 `请求批准` / `智能守护` / `完全访问 · Turbo`，全集群所有在线及重连设备自动同步生效，同时完整保留每台电脑各自的目录白名单与硬性禁令。
  - **双时间长期备忘录 + 跨机同步提示词库**：基于版本号与墓碑（Tombstone）防复活合并同步，本地与云端双重过滤 API Key / Token；更换底层大模型绝不失忆，常用文档排版规范与 `{{变量}}` 模板在所有关联电脑随取随用。
  - **Skill Hub 集中技能管理**：支持本机 6 类 Agent 目录与自定义盘符只读扫描、完整目录 SHA-256 去重、同名异版并排比对、独立托管仓纳管，以及 CC-Switch 风格多 Agent 矩阵变更预览与一键安全回滚。
- **近 30 天增量 SQLite 用量账本 & 开箱官方参考计价**：
  - **Antigravity**、**Codex**、**Claude Code** 按文件字节偏移持续增量回扫近 30 天完整用量（不截断长会话、不保存提示词正文），同账号多设备共享额度自动统一，主流模型开箱自动匹配官方公开参考单价并支持自定义覆盖与 CSV 导出。
- **局域网 / Tailscale 异网智能识别、离线扫码配对与无痛热更新**：
  - 自动区分物理 Wi-Fi/以太网与 **Tailscale / ZeroTier** 异网组网地址（自动剔除 WSL / Docker / VMware / 代理 TUN 等无效虚拟网卡），内置零外部依赖离线 SVG 配对二维码与「整段复制 → 单框粘贴自动拆分地址+配对码」；应用内 Ed25519 验签更新支持**已校验安装包本机缓存免重下**与**主控未连接时本机空闲一键跳过安装**。

---

## 快速开始

环境要求：**Node.js 22.5+**（使用内置 `node:sqlite`，已在 Node.js 22 / 24 验证）。

```bash
# 1. 安装依赖并编译全部 12 个工作区
npm install
npm run build

# 2. 运行全量自动化测试
npm test

# 3. 一键启动桌面端（自动拉起常驻控制面 + 本机节点 + 悬浮桌宠 + 工作室）
npm run dev:pet
```

### VPS / 服务器一键 Docker 自托管云端

```bash
cp deploy/.env.example deploy/.env
# 按需填写 KIVO_CLOUD_TOKEN 与可选 KIVO_CONSOLE_TOKEN
docker compose -f deploy/docker-compose.yml up -d --build
```

### 打包 Windows 安装包 / 绿色便携版

```bash
npm run package:win
```

---

## 开源协议

[MIT](./LICENSE) © 2026 NineSense9
