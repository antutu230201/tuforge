# TuForge 项目约定

- 回复和注释用中文
- 引擎层（src/agent）与界面层（src/renderer）严格解耦，引擎不 import electron
- 手写主循环，不引入 LangChain 等通用 agent 框架
- 改完代码跑 `npx tsc --noEmit` 和 `npm run build` 验证
- 提交信息用中文，格式 `feat: ...` / `fix: ...`
