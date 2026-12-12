// 所有对话框的入口：App 说打开哪个，这里渲染哪个。
import type { Settings } from '../../shared/types'
import type { Prefs } from '../prefs'
import type { Command } from '../logic/commands'
import type { DialogKind } from '../App'
import { CommandMenu, type AppCommand } from './CommandMenu'
import { Onboarding } from './Onboarding'
import { SettingsDialog } from './SettingsDialog'
import { ShortcutsDialog } from './ShortcutsDialog'

type ToastLevel = 'info' | 'success' | 'error'

export function Dialogs({ kind, settings, prefs, onUpdatePrefs, onSaveSettings, onClose, appCommands, onSlash, onToast }: {
  kind: DialogKind
  settings: Settings
  prefs: Prefs
  onUpdatePrefs: (patch: Partial<Prefs>) => void
  onSaveSettings: (patch: Partial<Settings>) => Promise<Settings>
  onClose: () => void
  appCommands: AppCommand[]
  onSlash: (command: Command) => void
  onToast: (message: string, level?: ToastLevel) => void
}): React.JSX.Element {
  return (
    <>
      {kind === 'settings' && (
        <SettingsDialog settings={settings} prefs={prefs} onSave={onSaveSettings} onUpdatePrefs={onUpdatePrefs} onClose={onClose} onToast={onToast} />
      )}
      {kind === 'shortcuts' && <ShortcutsDialog onClose={onClose} />}
      {kind === 'command' && <CommandMenu appCommands={appCommands} onSlash={onSlash} onClose={onClose} />}
      {kind === 'onboarding' && (
        <Onboarding settings={settings} prefs={prefs} onSave={onSaveSettings} onUpdatePrefs={onUpdatePrefs} onDone={onClose} onToast={onToast} />
      )}
    </>
  )
}
