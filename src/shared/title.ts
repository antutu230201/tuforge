// 主进程和界面共用的小工具函数（不依赖任何一方的东西）

/** 计划模式下，发出去的消息前面加的这段话。主进程和界面共用同一份，显示、起标题、导出时才知道去掉哪里 */
export const PLAN_PREFIX = '【计划模式】先用 update_plan 列出完整计划并说明，只做只读调查，不要修改文件或执行写操作，等我确认后再执行。任务：'

/** 去掉计划模式加的那段话，只留用户自己说的 */
export const stripPlanPrefix = (text: string): string => (text.startsWith(PLAN_PREFIX) ? text.slice(PLAN_PREFIX.length) : text)

/** 从一条用户消息推线程标题：去掉"【定时任务：xx】"这类前缀和计划模式加的说明，取第一行的前 30 个字 */
export function titleFromMessage(text: string): string {
  return stripPlanPrefix(text).replace(/^【[^】]*】\s*/, '').trim().split('\n')[0].trim().slice(0, 30) || '新任务'
}
