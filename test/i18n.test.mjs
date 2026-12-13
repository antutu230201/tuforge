// 界面语言包：中英完整、参数插值、逻辑层文案跟着语言走
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MESSAGES, t, makeT, localizeKnownText } from '../src/renderer/i18n.ts'
import { commandsFor, parseCommand, suggestCommands } from '../src/renderer/logic/commands.ts'
import { shortcutsFor } from '../src/renderer/logic/shortcuts.ts'
import { formatAgo, formatTime, formatTokens, weekdaysFor } from '../src/renderer/logic/format.ts'
import { scheduleFromForm } from '../src/renderer/logic/schedule-form.ts'
import { toolLabel, toolDetail, statusText } from '../src/renderer/logic/chat-items.ts'
import { presetLabel, effortLabel, effortOptionsFor, PRESET_OPTIONS } from '../src/renderer/presets.ts'
import { THEMES, themeLabel } from '../src/renderer/prefs.ts'
import { describeSchedule, formatNextRun } from '../src/agent/schedule.ts'

test('语言包每条都有中英，英文里不残留中文', () => {
  const entries = Object.entries(MESSAGES)
  assert.ok(entries.length > 300, `语言包条数 ${entries.length}`)
  for (const [key, value] of entries) {
    assert.ok(value.zh.trim(), `${key} 缺中文`)
    assert.ok(value.en.trim(), `${key} 缺英文`)
    assert.doesNotMatch(value.en, /[一-鿿]/, `${key} 英文残留中文：${value.en}`)
  }
})

test('带参数的文案把参数填进去，没传的原样留着', () => {
  assert.equal(t('zh', 'app.exportedTo', { path: '/tmp/a.md' }), '已导出到 /tmp/a.md')
  assert.equal(t('en', 'app.exportedTo', { path: '/tmp/a.md' }), 'Exported to /tmp/a.md')
  assert.equal(t('en', 'review.notesSent', { count: 3 }), 'Sent 3 comments to the agent')
  assert.equal(makeT('en')('sidebar.newTask'), 'New task')
  assert.equal(t('zh', 'sidebar.newTask'), '新任务', '默认中文文案不变')
})

test('逻辑层文案：命令、快捷键、工具、格式化都跟着语言走，中文默认不变', () => {
  assert.equal(commandsFor('en').find((c) => c.name === 'new').summary, 'New task')
  assert.match(parseCommand('/plan fix it', 'en').command.fill, /update_plan/)
  assert.doesNotMatch(parseCommand('/plan fix it', 'en').command.fill, /[一-鿿]/)
  assert.equal(suggestCommands('/', 1, 'en').length, commandsFor('en').length)
  assert.equal(shortcutsFor('en')[0].label, 'New task')
  assert.equal(shortcutsFor('en')[0].group, 'Global')
  assert.equal(shortcutsFor('zh')[0].group, '全局')
  assert.equal(toolLabel('edit_file', 'en'), 'Edit file')
  assert.equal(toolLabel('edit_file'), '修改文件')
  assert.equal(toolDetail('read_output', { task_id: 3 }, 'en'), 'Task 3')
  assert.equal(statusText('running', 'en'), 'Running')
  const now = new Date(2026, 11, 13, 12, 0).getTime()
  assert.equal(formatTime(new Date(2026, 11, 12, 18, 40).getTime(), now, 'en'), 'Yesterday 18:40')
  assert.equal(formatAgo(now - 5 * 60_000, now, 'en'), '5 min ago')
  assert.equal(formatTokens(234_500, 'en'), '234.5k')
  assert.equal(formatTokens(234_500), '23.4 万')
  assert.deepEqual(weekdaysFor('en'), ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
  assert.equal(
    scheduleFromForm({ kind: 'interval', once: '', minutes: '0', time: '09:00', weekday: '1' }, now, 'en').error,
    'Interval must be at least 1 minute'
  )
})

test('预设、推理强度、主题、定时描述的英文名', () => {
  assert.equal(presetLabel(PRESET_OPTIONS.find((p) => p.id === 'mock'), 'en'), 'Offline demo (no key needed)')
  assert.equal(presetLabel(PRESET_OPTIONS.find((p) => p.id === 'mock')), '离线演示（无需 Key）')
  assert.equal(effortLabel('high', 'en'), 'High')
  assert.equal(effortLabel(undefined), '默认')
  assert.doesNotMatch(effortOptionsFor('en').map((o) => o.hint).join(' '), /[一-鿿]/)
  assert.equal(themeLabel(THEMES[0], 'en'), 'Light')
  assert.equal(describeSchedule({ kind: 'daily', time: '09:00' }, 'en'), 'Daily at 09:00')
  assert.equal(describeSchedule({ kind: 'weekly', weekday: 1, time: '09:00' }, 'en'), 'Every Monday at 09:00')
  assert.equal(describeSchedule({ kind: 'daily', time: '09:00' }), '每天 09:00')
  assert.equal(formatNextRun(nowPlus(3), Date.now(), 'en'), 'in 3 min')
  function nowPlus(minutes) { return Date.now() + minutes * 60_000 }
})

test('主进程固定说法只在英文时翻译，中文原样、陌生文本原样', () => {
  assert.equal(localizeKnownText('en', '任务已停止'), 'Task stopped')
  assert.equal(localizeKnownText('zh', '任务已停止'), '任务已停止')
  assert.equal(localizeKnownText('en', 'some real error'), 'some real error')
  assert.equal(localizeKnownText('en', '等待你确认：run_command'), 'Awaiting confirmation: run_command')
  assert.equal(t('en', 'format.fileCount', { count: 1 }), '1 file')
  assert.equal(t('en', 'format.fileCount', { count: 2 }), '2 files')
  assert.equal(t('zh', 'format.fileCount', { count: 1 }), '1 个文件')
})
