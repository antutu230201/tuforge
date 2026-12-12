# 贡献指南

欢迎贡献！提交前请：
1. `npm ci && npx tsc --noEmit && npm test && npm run build` 全部通过
2. 提交信息用中文，格式 `feat: ...` / `fix: ...` / `style: ...`
3. 引擎层（src/agent）不 import electron；手写主循环，不引入 LangChain 等通用框架
4. 界面改动附截图
