// 账本落盘：一个 JSON 文件，默认在 ~/.tuforge/costs.json（TuForge 和 MCP 服务器共用同一个文件）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultLedger, type Ledger } from './core.js'

export function defaultLedgerFile(): string {
  return process.env.TUFORGE_COST_FILE || join(homedir(), '.tuforge', 'costs.json')
}

interface Loaded {
  ledger: Ledger
  /** 文件不存在或损坏，这次是用默认值新建的 */
  fresh: boolean
}

/**
 * 读账本。文件不存在就新建默认账本。
 * 文件损坏时不丢数据：把坏文件改名留档，再新建一份。
 */
export function loadLedger(file: string): Loaded {
  if (!existsSync(file)) return { ledger: defaultLedger(), fresh: true }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<Ledger>
    if (parsed.version !== 1 || !Array.isArray(parsed.records) || !Array.isArray(parsed.prices)) throw new Error('结构不对')
    return {
      ledger: { version: 1, records: parsed.records, prices: parsed.prices, budgets: parsed.budgets ?? {} },
      fresh: false
    }
  } catch {
    const backup = `${file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`
    renameSync(file, backup)
    const ledger = defaultLedger()
    saveLedger(file, ledger)
    console.error(`[cost-butler] 账本文件读不出来，已另存为 ${backup} 并新建了一份默认账本`)
    return { ledger, fresh: true }
  }
}

/** 先写临时文件再改名，避免写一半崩溃把账本写坏 */
export function saveLedger(file: string, ledger: Ledger): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
  renameSync(tmp, file)
}
