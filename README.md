# TuForge

[![CI](https://github.com/antutu230201/tuforge/actions/workflows/ci.yml/badge.svg)](https://github.com/antutu230201/tuforge/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/antutu230201/tuforge)](https://github.com/antutu230201/tuforge/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

开源桌面编程 Agent。像 Codex 桌面版那样，在桌面窗口里让 AI 读你的代码、改你的代码、跑你的测试——改之前先让你过目。

![TuForge 界面](docs/screenshot.png)

## 演示

下面这段 GIF 用的是**离线演示模型**：不联网、不要 API Key，按固定剧本驱动真实的 agent 主循环（工具是真的，文件真的被改了）。

![演示：发任务 → Agent 读代码、改文件、跑验证 → 在 Review 里看改动 → 打开预览](docs/demo.gif)

| 浅色 | 护眼绿 |
| --- | --- |
| ![浅色主题](docs/screenshot-light.png) | ![护眼绿主题](docs/theme-green.png) |

另有赛博紫、经典蓝、炫彩极光等共 7 套主题，在 `设置 → 外观` 里切换。

## 它能做什么

- **干活**：自己列目录、读文件、搜索、改代码、跑命令、看 Git；每一步都列在对话里，点开能看参数和输出
- **先过目再落地**：逐个审批模式下，改文件和跑命令都要你点允许（审批卡里直接看 diff）；也可以全自动执行
- **危险命令拦截**：借鉴 Claude Code / Codex 的 deny 优先，`rm -rf /`、`curl | sh`、git 强推、读 `.env`/`.ssh` 等即使自动批准也直接拒绝，前台和后台命令都拦
- **限流重试**：429 / 5xx / 网络错误自动重试，等待时长尊重服务商的 `Retry-After`（上限 60 秒），没给时退避加抖动；等待期间点停止立刻醒来，限流耗尽明确报限流而不是"连不上"
- **工作树隔离**：给任务选"工作树"，它就在项目的一份独立副本（git worktree）和独立分支里干活，碰不到你手上正在写的代码；审完在 Review 面板里一键合并回主分支
- **Review 面板**：逐行看改动，对着某一行留批注、一键发给 Agent 去改；按块、按文件或全部地接受 / 放弃；写提交信息、提交、推送
- **内置浏览器和终端**：Agent 启动了开发服务器，直接在旁边的面板里看页面；终端里能在任务的工作目录跑命令
- **抓网页查资料**：借鉴 Claude Code 的 WebFetch，`fetch_url` 工具直接把公开网页（官方文档、报错说明）转成文本给 Agent 读，不用靠 `curl`；只抓公网地址，本机/内网/云元数据地址和跳转到内网一律拒绝，抓取前走审批让你看清地址
- **大文件分页读**：借鉴 Claude Code 的 Read，`read_file` 支持 `offset`/`limit` 分段读大日志和生成文件（默认一次最多 2000 行，末尾提示共多少行、下一页从哪行接着读），不再因为文件超过 1MB 就读不了；`.env`/`.ssh` 等凭据文件 read_file 和 grep 都不读进上下文（`.env.example` 模板除外）
- **跨行搜索**：借鉴 Claude Code Grep 的 multiline，`grep` 设 `multiline=true` 后 pattern 可以跨行匹配（`\n` 或 `[\s\S]`），跨行的函数签名、链式调用不用再整文件读；CRLF 文件也能对上，计数/只列文件/上下文模式照常可用；`path` 还能只搜某个子目录或单个文件，大仓库里不让无关目录先把扫描上限吃掉
- **搜索尊重 .gitignore**：借鉴 Claude Code Grep 背后的 ripgrep，列文件、glob 找文件、grep 搜索都按根目录与子目录的 `.gitignore` 跳过构建产物、日志和生成代码（`!` 放行也算），不白占扫描额度、不拿生成文件里的旧代码误导模型；明确指定单个文件时照常能搜
- **搜索上下文分两侧**：借鉴 Claude Code Grep 的 `-B`/`-A`，`grep` 的 `before_context`/`after_context` 只带命中行上面或下面几行（如只看函数签名下面的函数体），不用把不需要的那一侧也塞进上下文；`context_lines` 仍是两侧默认值，单侧参数只覆盖自己那一侧
- **定时任务**：仅一次、每隔几分钟、每天、每周。可以唤醒已有任务接着干，也可以每次新开一个
- **任务状态一目了然**：侧栏的状态点区分运行中 / 等你确认 / 阻塞 / 已完成，别的任务需要你出面时标未读
- **排队追问**：任务还在跑时输入的话先排队，这一轮结束后自动发出
- **模型中立**：阿里云百炼、DeepSeek、讯飞星辰、TokenRhythm、OpenCode Go，或任何 OpenAI 兼容接口；推理强度分默认 / 低 / 中 / 高四档
- **成本管家**：每轮的用量和花费记进本地账本，按模型价格和夜间折扣时段计价，可设每天 / 每月预算
- **7 套主题**、首次使用引导、Markdown 与代码高亮、图片附件、`@` 引用文件、斜杠命令、命令菜单、计划模式、夜间折扣排队、cc-switch 配置导入、检查点回滚

## 快捷键

键位对齐 Codex 桌面版（Windows / Linux 用 Ctrl，macOS 用 ⌘）。

| 按键 | 作用 |
| --- | --- |
| `Ctrl+N` | 新任务 |
| `Ctrl+J` | 终端面板 |
| `Ctrl+Shift+G` | Review 改动 |
| `Ctrl+T` | 内置浏览器 |
| `Ctrl+Shift+E` | 文件树 |
| `Ctrl+Shift+M` | 选择模型和推理强度 |
| `Ctrl+K` | 命令菜单 |
| `Ctrl+Alt+A` | 跳到下一个需要你处理的任务 |
| `Ctrl+B` | 显示 / 隐藏侧栏 |
| `Ctrl+O` | 打开文件夹（切换项目） |
| `Ctrl+,` | 设置 |
| `Ctrl+/` | 快捷键说明 |
| `Enter` / `Ctrl+Enter` | 发送（任务运行中则排队）；`Shift+Enter` 换行 |
| `Enter` / `Esc` | 有待确认的操作时：允许 / 拒绝 |

## 技术路线

- **Electron + React + TypeScript**
- **手写 agent 主循环**，不依赖 LangChain 等通用 agent 框架
- **确定性代码检索**（ripgrep / glob），不用向量检索
- **模型中立**：统一接口接百炼、DeepSeek 等国内 API，可切换、可统计成本

## 架构

```
界面层 (src/renderer)   纯逻辑(logic/) 可单测，组件只负责画；对话、面板、对话框
主进程 (src/main)       运行管理、会话存储、定时调度、Review 的 Git 操作、IPC
编排层 (src/agent)      主循环：思考 → 调工具 → 执行 → 结果回喂；不依赖 Electron
工具层                  读文件 / 搜索 / 编辑 / 跑命令 / Git / 工作树 / 预览
模型层                  多厂商统一接口（OpenAI 兼容 + 离线演示）/ 上下文压缩
成本管家 (packages/)    token 账本 / 价格表 / 预算 / 折扣时段，同时发布为独立的 MCP 包
```

## 开发

```bash
npm install
npm run dev
```

第一次打开会带你走一遍引导。只想先看看的话，服务商选**离线演示（无需 Key）**：
在任意 Git 仓库里放一个 `math.js`，把加法写成减法，然后对它说"math.js 里的 add 函数有 bug，修好它"。

## 测试

```bash
npm test            # 单元测试：引擎、主进程、界面逻辑、成本管家
npm run typecheck
npm run ui:verify   # 逐页逐按钮的界面验证（会启动应用，结果和截图在 screenshots/）
npm run demo        # 重新录制 docs/ 下的演示 GIF 和截图
```

`npm run ui:verify` 在隔离的环境里启动应用（独立的应用数据目录和主目录，不要 Key、不联网），
每一步是一个动作加一条断言加一张截图，报告在 `screenshots/ui-verify-report.json`。

## 打包

```bash
npm run dist:win   # Windows 安装包
npm run dist:mac   # macOS dmg
npm run dist       # 当前平台
```

## 成本管家 MCP

TuForge 用的成本账本同时是一个独立的 MCP 服务器，Claude Code、Codex 等任何支持 MCP 的 agent 都能接：
记账、按日期 / 模型汇总、设预算、问"现在跑还是等到夜里跑"。数据只存在本地一个 JSON 文件里，不联网。

```json
{
  "mcpServers": {
    "cost-butler": { "command": "npx", "args": ["-y", "cost-butler-mcp"] }
  }
}
```

TuForge 里不用手改配置：`设置 → 数据与关于 → 把成本管家加到 MCP`。源码和说明在 [`packages/cost-mcp`](packages/cost-mcp)。

## 扩展

- **MCP 插件**：`~/.tuforge/mcp.json` 或项目里的 `.tuforge/mcp.json`
- **Skills**：`.tuforge/skills/*/SKILL.md`
- **项目记忆**：自动加载 `AGENTS.md`

## 评估

`eval/` 内置 8 个编程任务（修 bug、加功能、重命名、新建文件、跨文件找 bug），
每个任务在临时目录执行并跑验证命令，量化成功率、工具调用次数、token 和耗时。

```bash
TUFORGE_BASE_URL=... TUFORGE_API_KEY=... TUFORGE_MODEL=... npx tsx eval/run.ts
```

实测记录（2026-12-12，免费 Colab T4 自托管）：Qwen3.5-9B（4bit）通过 **7/8**（46,959 tokens）；
- Spark-X2.6（讯飞星辰）：8/8 通过，44,639 tokens，约 343 秒
- xing4.1-preview（TokenRhythm）：7/8 通过，42,343 tokens，约 92 秒
Qwen2.5-3B 两轮分别为 2/5 与 1/5。模型差距一目了然，换大模型预期进一步提升——
评估集的价值正是把这种差距量化出来。

## License

MIT
