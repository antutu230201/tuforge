// 离线演示模式的说明：选了"离线演示"服务商时在设置和新手引导里显示
import { Sparkles } from 'lucide-react'

export function MockNotice(): React.JSX.Element {
  return (
    <div className="mock-notice" data-testid="mock-notice">
      <Sparkles size={15} />
      <div>
        <b>不需要 API Key，也不联网。</b>模型按固定剧本工作：看项目结构 → 读文件 → 改一处典型 bug → 跑命令验证。
        工具都是真的（真的读文件、改文件、跑命令）。想看完整效果，在工作区放一个把加法写成减法的 <code>math.js</code>，
        然后对 Agent 说"math.js 里的 add 函数有 bug，修好它"。填入 API Key 后即可处理真实任务。
      </div>
    </div>
  )
}
