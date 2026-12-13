// 右侧面板的入口：按种类渲染对应的面板
import type { Settings } from '../../shared/types'
import type { ThreadData } from '../logic/threads'
import type { Panel } from './panel'
import type { Prefs } from '../prefs'
import type { BrowserRequest } from './BrowserPanel'
import { AutomationPanel } from './AutomationPanel'
import { BrowserPanel } from './BrowserPanel'
import { CostPanel } from './CostPanel'
import { FileTreePanel } from './FileTreePanel'
import { ReviewPanel } from './ReviewPanel'
import { TerminalPanel } from './TerminalPanel'

type ToastLevel = 'info' | 'success' | 'error'

export function PanelHost({ panel, thread, settings, prefs, onUpdatePrefs, browserRequest, automationSeed, onClose, onToast, onInsertText, onSendToAgent, onAutomationSeedConsumed }: {
  panel: Panel
  thread: ThreadData
  settings: Settings
  prefs: Prefs
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  browserRequest: BrowserRequest | null
  automationSeed: { prompt: string; sessionId: string } | null
  onClose: () => void
  onToast: (message: string, level?: ToastLevel) => void
  /** 把文字插到当前输入框 */
  onInsertText: (text: string) => void
  /** 把一段话发到这个任务里 */
  onSendToAgent: (text: string) => void
  onAutomationSeedConsumed: () => void
}): React.JSX.Element {
  switch (panel) {
    case 'terminal':
      return <TerminalPanel key={thread.id} thread={thread} onClose={onClose} onToast={onToast} />
    case 'browser':
      return <BrowserPanel request={browserRequest} onClose={onClose} onToast={onToast} />
    case 'files':
      return <FileTreePanel key={thread.id} thread={thread} onInsert={onInsertText} onClose={onClose} onToast={onToast} />
    case 'review':
      return <ReviewPanel key={thread.id} thread={thread} onClose={onClose} onSendToAgent={onSendToAgent} onToast={onToast} />
    case 'automations':
      return <AutomationPanel thread={thread} seed={automationSeed} onSeedConsumed={onAutomationSeedConsumed} onClose={onClose} onToast={onToast} />
    case 'cost':
      return <CostPanel onClose={onClose} onToast={onToast} prefs={prefs} onUpdatePrefs={onUpdatePrefs} />
  }
}
