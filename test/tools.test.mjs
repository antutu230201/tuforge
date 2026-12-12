// 工具层冒烟测试：路径沙箱必须拦截越界
import assert from 'node:assert'
import { execSync } from 'node:child_process'
// 用 tsx 跑 TS 源码断言
const out = execSync(`npx tsx -e "
import { resolveInWorkspace } from './src/agent/tools/index.ts';
try { resolveInWorkspace('/tmp/ws', '../../etc/passwd'); console.log('FAIL') }
catch { console.log('BLOCKED') }
console.log(resolveInWorkspace('/tmp/ws', 'a/b.ts'))
"`, { encoding: 'utf8' })
assert.ok(out.includes('BLOCKED'), '路径越界未拦截')
assert.ok(out.includes('/tmp/ws/a/b.ts'), '正常路径解析错误')
console.log('tools.test ok')
