# TuForge

[![CI](https://github.com/antutu230201/tuforge/actions/workflows/ci.yml/badge.svg)](https://github.com/antutu230201/tuforge/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/antutu230201/tuforge)](https://github.com/antutu230201/tuforge/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)


![TuForge 界面](docs/screenshot.png)

开源桌面编程 Agent。像 Codex 桌面版、Claude 桌面版那样，在桌面窗口里让 AI 读你的代码、改你的代码、跑你的测试。

## 技术路线

- **Electron + React + TypeScript**（与 Claude 桌面版、Cursor、WorkBuddy 同路线）
- **手写 agent 主循环**，不依赖 LangChain 等通用 agent 框架
- **确定性代码检索**（ripgrep / glob），不用向量检索
- **模型中立**：统一接口接百炼、DeepSeek 等国内 API，可切换、可统计成本

## 架构

```
界面层 (React)      会话列表 / 聊天区 / diff 预览 / 权限审批
编排层 (agent/)     主循环：思考 → 调工具 → 执行 → 结果回喂
上下文层            相关文件选择 / 摘要压缩 / 分层记忆
工具层              读文件 / 搜索 / 编辑 / 跑命令 / Git
模型层              多厂商统一接口 / 模型路由 / 成本统计
安全层              命令白名单 / 危险操作拦截 / 改动可回滚
```

## 开发

```bash
npm install
npm run dev
```

## 打包

```bash
npm run dist:win   # Windows 安装包
npm run dist:mac   # macOS dmg
npm run dist       # 当前平台
```

## 功能

- 多会话列表，独立记忆，重启不丢
- 流式输出，工具调用实时展示
- 改文件/跑命令前审批，edit 带 diff 预览
- 上下文两级压缩：旧工具输出截断 + 模型摘要备忘
- AGENTS.md 项目记忆自动加载
- 模型中立：百炼 / DeepSeek / OpenCode Go / 自定义 OpenAI 兼容接口
- 路径沙箱、输出截断、token 用量统计

## 状态

第一版可用：给一个小任务，agent 自己读代码、改代码、跑通测试。持续迭代中。

## License

MIT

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

- cc-switch 配置导入：设置里一键读取 cc-switch / Claude Code / Codex 现有配置
- 🌙 夜间折扣排队：勾选后非折扣时段任务排队，22:00 自动发送（百炼 5 折 / 千帆 2 折）

## 功能一览
- 桌面编程 Agent：8+ 工具（读/搜/改/写/命令/git/计划/子 agent），审批 + diff 预览，检查点自动备份
- MCP 插件：`~/.tuforge/mcp.json` 或项目 `.tuforge/mcp.json`；Skills：`.tuforge/skills/*/SKILL.md`
- 国内 Token Plan 优化：cc-switch 导入、夜间折扣排队、成本估算
- 界面：7 主题（浅色/深色/跟随系统/护眼绿/赛博紫/经典蓝/炫彩极光）、首次引导、Markdown+代码高亮
- 终端/Git/文件树面板、图片附件、语音输入、会话搜索、导出对话、斜杠命令
- 排队追问：任务运行中输入的消息先排队，当前轮结束自动发送（可逐条取消）
- 危险命令拦截：借鉴 Claude Code / Codex 的 deny 优先，`rm -rf /`、`curl | sh`、git 强推、读 `.env`/`.ssh` 等即使自动批准也直接拒绝；`write_file` 新建嵌套路径自动建父目录
