// 快捷键说明（Ctrl+/）
import { Dialog, DialogBody, Kbd } from './ui'
import { SHORTCUTS } from '../logic/shortcuts'
import { isMac } from '../logic/shortcuts'

const GROUPS = ['全局', '面板', '对话', '审批']

export function ShortcutsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const mac = isMac()
  return (
    <Dialog title="快捷键" subtitle={`键位对齐 Codex 桌面版${mac ? '，下面显示的是 Mac 上的按键' : '；Mac 上把 Ctrl 换成 ⌘'}`} onClose={onClose} width={620}>
      <DialogBody className="shortcuts">
        {GROUPS.map((group) => (
          <section key={group} className="shortcut-group">
            <h3>{group}</h3>
            {SHORTCUTS.filter((item) => item.group === group).map((item) => (
              <div key={`${item.group}-${item.keys}-${item.label}`} className="shortcut-row">
                <span className="shortcut-label">{item.label}</span>
                <Kbd>{item.keys}</Kbd>
              </div>
            ))}
          </section>
        ))}
        <p className="shortcut-note">在输入框里打 <Kbd>@</Kbd> 可以引用工作区文件，打 <Kbd>/</Kbd> 可以看到全部命令。</p>
      </DialogBody>
    </Dialog>
  )
}
