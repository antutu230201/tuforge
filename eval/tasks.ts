export interface EvalTask {
  id: string
  name: string
  /** 任务开始前写入工作区的初始文件 */
  files: Record<string, string>
  prompt: string
  /** 验证命令，退出码 0 为通过 */
  check: string
}

export const TASKS: EvalTask[] = [
  {
    id: 'fix-bug',
    name: '修 bug：加法写成了减法',
    files: {
      'math.js': 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n'
    },
    prompt: 'math.js 里的 add 函数有 bug，修好它。',
    check: 'node -e "const {add}=require(\'./math.js\'); if(add(2,3)!==5) process.exit(1)"'
  },
  {
    id: 'add-feature',
    name: '加功能：实现 multiply',
    files: {
      'math.js': 'function add(a, b) {\n  return a + b\n}\nmodule.exports = { add }\n'
    },
    prompt: '在 math.js 里新增 multiply(a, b) 函数并导出，不要破坏现有 add。',
    check: 'node -e "const m=require(\'./math.js\'); if(m.add(1,2)!==3||m.multiply(3,4)!==12) process.exit(1)"'
  },
  {
    id: 'rename-var',
    name: '重命名变量',
    files: {
      'app.js': 'const usrName = "tu"\nconsole.log(usrName)\nmodule.exports = { usrName }\n'
    },
    prompt: '把 app.js 里的 usrName 全部重命名为 userName，包括导出。',
    check: 'node -e "const m=require(\'./app.js\'); if(m.userName!==\'tu\'||\'usrName\' in m) process.exit(1)" && ! grep -q usrName app.js'
  },
  {
    id: 'create-file',
    name: '新建文件：问候模块',
    files: {},
    prompt: '新建 greet.js，导出 greet(name) 函数，返回 "你好，" + name。',
    check: 'node -e "const {greet}=require(\'./greet.js\'); if(greet(\'tu\')!==\'你好，tu\') process.exit(1)"'
  },
  {
    id: 'find-and-fix',
    name: '跨文件找 bug',
    files: {
      'config.js': 'module.exports = { port: 3000, host: "localhost" }\n',
      'server.js': 'const config = require("./config")\nconsole.log(`listening on ${config.host}:${config.prot}`)\n'
    },
    prompt: 'server.js 打印的端口是 undefined，找出并修好 bug。',
    check: 'node server.js | grep -q "localhost:3000"'
  }
]
