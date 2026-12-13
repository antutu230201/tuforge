// 离线演示模式的说明：选了"离线演示"服务商时在设置和新手引导里显示
import { Sparkles } from 'lucide-react'
import { useI18n } from '../i18n'

export function MockNotice(): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div className="mock-notice" data-testid="mock-notice">
      <Sparkles size={15} />
      <div>
        <b>{t('mockNotice.lead')}</b>{t('mockNotice.rest')}
      </div>
    </div>
  )
}
