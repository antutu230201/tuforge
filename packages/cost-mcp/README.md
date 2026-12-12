# cost-butler-mcp — 成本管家

给任意编程 agent 用的**本地 token 成本账本**，以 MCP 服务器形式提供：记账、汇总、预算告警、价格表、夜间折扣时段。
数据只存在本地一个 JSON 文件里，不联网、不采集任何东西。

TuForge 内置的就是这一份实现（主进程直接复用 `core`），所以 TuForge 界面上的花费和你在别的 agent 里查到的数字是同一套算法。

## 能做什么

- **记账**：每次模型调用后记一笔 token 用量，自动按价格表算钱；落在折扣时段自动打折
- **汇总**：按日期 / 模型 / agent / 服务商看一段时间的花费和用量
- **预算**：设每天或每月上限，每次记账都会顺带报告用了多少；接近上限和超支有提示
- **价格表**：按「服务商 + 模型」配单价，支持 `*` 通配；改价只影响之后的记录
- **折扣时段**：问一句"现在跑还是等到夜里跑"，它算出两种花费和差额，方便 agent 决定要不要把任务推迟到折扣时段

## 接入

装好之后在各家的 MCP 配置里加一条（stdio）：

```json
{
  "mcpServers": {
    "cost-butler": { "command": "npx", "args": ["-y", "cost-butler-mcp"] }
  }
}
```

| 客户端 | 配置位置 |
| --- | --- |
| Claude Code | `claude mcp add cost-butler -- npx -y cost-butler-mcp` |
| Codex | `~/.codex/config.toml` 的 `[mcp_servers.cost-butler]` |
| TuForge | `~/.tuforge/mcp.json`（设置里也有一键添加） |
| 其它 | 任何支持 stdio MCP 的客户端 |

然后就可以直接对话：

```text
帮我把今天用掉多少 token 记一下：deepseek-chat，输入 12 万，输出 3 万
这周哪个模型最花钱？
给我设个每天 5 元的预算
百炼现在是不是折扣时段？这个任务大约 20 万 token，要不要等到夜里跑？
```

## 工具

| 工具 | 作用 |
| --- | --- |
| `record_usage` | 记一笔用量并算出花费，返回预算使用情况 |
| `cost_summary` | 按日期 / 模型 / agent / 服务商汇总 |
| `budget_status` | 每日、每月预算的已用和剩余 |
| `set_budget` | 设置或取消预算（金额传 0 表示取消） |
| `list_prices` | 查看价格表 |
| `upsert_price` | 新增或替换单价，可带折扣时段 |
| `remove_price` | 删除单价 |
| `discount_window` | 现在是否在折扣时段、还要等多久、能省多少 |
| `list_records` | 最近的记账明细 |

## 价格从哪来

自带的价格只是**兜底估算**（¥2.8 / 百万 token，沿用 TuForge 界面里一直用的口径），不是任何厂商的报价。
第一次用请按自己的套餐设一遍，例如：

```text
deepseek-chat：输入 2 元、输出 8 元每百万 token，夜里 00:30–08:30 半价
```

## 数据

- 账本：`~/.tuforge/costs.json`（可用环境变量 `TUFORGE_COST_FILE` 改位置）
- 写入是「先写临时文件再改名」，不会写坏
- 文件读不出来时会把坏文件另存为 `costs.json.broken-<时间>` 再新建一份，不丢数据

## 从源码运行

```bash
npm install && npm run build
node dist/cli.js            # stdio MCP 服务器
npm test                    # 核心逻辑 + 用真实 MCP 客户端的端到端测试
```

需要 Node.js 18 及以上。

## License

MIT
