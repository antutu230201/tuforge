# 发布 cost-butler-mcp 到 npm（操作说明）

这份说明是给仓库主人手动操作用的。发布走 GitHub Actions，不需要在自己电脑上跑 `npm publish`，
也不用把 npm 令牌写进任何文件或聊天里。

## 发布就绪度检查（2026-12-13 已核对）

| 项目 | 状态 |
| --- | --- |
| 包名 / 版本 | `cost-butler-mcp` / `0.1.0`（`package.json` 与 `src/server.ts` 的 `SERVER_VERSION` 一致） |
| 入口 | `bin: cost-butler-mcp → dist/cli.js`，文件带 `#!/usr/bin/env node`；npm 安装时会自动给 bin 加可执行权限 |
| 打包内容 | `files` 只含 `dist`、`README.md`、`LICENSE`；干跑打包共 15 个文件、约 22.6 kB，不含源码和测试 |
| 构建 | `prepublishOnly` 会先构建；发布 workflow 里也会先 `npm run build:cost-mcp` 再跑全量 `npm test`，测试不过不会发布 |
| 元信息 | 描述、关键词、MIT 协议、`repository`（含 `directory: packages/cost-mcp`）、Node >= 18 都已填 |
| 依赖 | 只有 `@modelcontextprotocol/sdk` 和 `zod` 两个运行时依赖 |
| 名字是否被占 | 2026-12-13 网页搜索没找到同名 npm 包，大概率还没被注册；**发布前请在 npmjs.com 再搜一次确认**，如果已被别人占用，需要改包名（连带改 TuForge 市场清单和 README 里的 `npx -y cost-butler-mcp`） |

还没做的（不阻塞发布，可选）：`homepage` / `bugs` 字段、npm provenance（来源证明）。

## 第一次发布，一步步来

### 1. 准备 npm 账号和令牌

1. 在 npmjs.com 注册/登录账号（建议开启双重验证）。
2. 头像菜单 → **Access Tokens** → **Generate New Token** → 选 **Granular Access Token**：
   - 权限选 **Read and write**，范围选 **All packages**（包还没发布时没法只选这一个包；发布后可以换成只限 `cost-butler-mcp` 的令牌）。
   - 过期时间按你习惯选，记下到期日，到期后要换新令牌。
3. 令牌只显示一次，复制后直接粘到下一步的 GitHub secret 里，不要发到聊天、不要存进仓库文件。

### 2. 把令牌配到 GitHub 仓库 secret

1. 打开仓库 `antutu230201/tuforge` → **Settings** → **Secrets and variables** → **Actions**。
2. **New repository secret**：名字填 `NPM_TOKEN`（必须一字不差，workflow 里就是这个名字），值粘贴刚才的令牌。
3. 保存。之后谁都看不到这个值，包括你自己，只能覆盖或删除。

### 3. 触发发布（二选一，推荐打 tag）

发布 workflow 是 `.github/workflows/publish-cost-mcp.yml`，两种触发方式都会真的发布：

- **打 tag（推荐）**：在 GitHub 仓库页 **Releases** 里新建 tag `cost-mcp-v0.1.0`（版本号要和 `packages/cost-mcp/package.json` 里的 `version` 一致），或本地执行
  `git tag cost-mcp-v0.1.0 && git push origin cost-mcp-v0.1.0`。
- **手动触发**：仓库 **Actions** → **Publish cost-butler-mcp** → **Run workflow**。注意：这会直接发布当前 `package.json` 里的版本，没有二次确认，点之前先确认版本号对。

workflow 会依次：装依赖 → 构建 cost-mcp → 跑全量测试 → `npm publish --access public`。
平时的 push 和 PR 不会触发发布。

### 4. 验证发布成功

1. Actions 里这次运行是绿的，`npm publish` 那一步日志里能看到 `+ cost-butler-mcp@0.1.0`。
2. 打开 npmjs.com 搜 `cost-butler-mcp`，能看到包页面、README 和版本号。
3. 在任意一台装了 Node 18+ 的电脑上试跑（它会以 stdio MCP 服务器方式等输入，看到 stderr 打印"已启动"就是好的，Ctrl+C 退出）：

   ```bash
   npx -y cost-butler-mcp
   ```

4. 在 TuForge 设置 → 插件市场里安装成本管家，新开任务问 Agent"这周花了多少"，能查到账就说明整条链通了。

## 之后发新版本

1. 改代码后，同时改两个地方的版本号：`packages/cost-mcp/package.json` 的 `version` 和 `src/server.ts` 的 `SERVER_VERSION`（保持一致）。
2. npm 不允许覆盖已发布的版本：每个版本号只能发一次，发错了只能发下一个号。
3. 打新 tag（如 `cost-mcp-v0.1.1`）推送，重复上面的触发和验证。
4. 如果某个版本有严重问题，在 npm 包页面把该版本 **deprecate**（标记弃用并写明原因），不要指望 unpublish（发布超过 72 小时基本删不掉）。

## 常见失败

- **`403 Forbidden` / `ENEEDAUTH`**：`NPM_TOKEN` 没配、过期了，或者令牌没有写权限。回第 1、2 步重做。
- **`403` 且提示包名相似或已被占用**：名字被别人注册了，需要改包名再发。
- **测试步骤红了**：发布被自动拦下是好事，先修测试，不要绕过 workflow 在本地强发。
- **发出去的版本和 tag 对不上**：以 `package.json` 的 `version` 为准，tag 只是触发器；下次把两者对齐。
