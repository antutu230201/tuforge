// 快捷键说明（Ctrl+/）
import { Dialog, DialogBody, Kbd } from './ui'
import { shortcutsFor, isMac, type ShortcutGroup } from '../logic/shortcuts'
import { useI18n, type StringKey } from '../i18n'

const GROUPS: Array<{ id: ShortcutGroup; labelKey: StringKey }> = [
  { id: 'global', labelKey: 'shortcut.groupGlobal' },
  { id: 'panels', labelKey: 'shortcut.groupPanels' },
  { id: 'chat', labelKey: 'shortcut.groupChat' },
  { id: 'approval', labelKey: 'shortcut.groupApproval' }
]

export function ShortcutsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const { lang, t } = useI18n()
  const mac = isMac()
  const shortcuts = shortcutsFor(lang)
  return (
    <Dialog title={t('shortcuts.title')} subtitle={mac ? t('shortcuts.subtitleMac') : t('shortcuts.subtitle')} onClose={onClose} width={620}>
      <DialogBody className="shortcuts">
        {GROUPS.map((group) => (
          <section key={group.id} className="shortcut-group">
            <h3>{t(group.labelKey)}</h3>
            {shortcuts.filter((item) => item.groupId === group.id).map((item) => (
              <div key={`${item.groupId}-${item.keys}-${item.label}`} className="shortcut-row">
                <span className="shortcut-label">{item.label}</span>
                <Kbd>{item.keys}</Kbd>
              </div>
            ))}
          </section>
        ))}
        <p className="shortcut-note">{t('shortcuts.noteBefore')} <Kbd>@</Kbd> {t('shortcuts.noteMiddle')} <Kbd>/</Kbd> {t('shortcuts.noteAfter')}</p>
      </DialogBody>
    </Dialog>
  )
}
