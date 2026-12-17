import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { parse } from 'csv-parse/sync'

const maxRows = 50_000
const maxBytes = 32 * 1024 * 1024
const maxRecordSize = 1024 * 1024
const maxColumns = 128
class ImportError extends Error {}

const author = ['author', '作者', '发送者', '發送者', '发件人', '寄件者']
const layouts = {
  A: {
    title: ['conversation', '会话', '对话', '会话名称', '对话名称', '交談', '對話', '對話名稱'],
    stamp: ['time', '时间', '時間'],
    author,
    body: ['message', '消息', '訊息', '消息内容', '訊息內容'],
  },
  B: {
    title: ['chatname', '聊天名称', '聊天名', '聊天名稱', '交談名稱'],
    stamp: ['createdat', '创建时间', '建立時間', '創建時間'],
    author,
    body: ['messagecontent', '消息内容', '訊息內容'],
  },
  C: {
    app: ['clientapp', '客户端应用', '客户端应用程序', '用戶端應用程式'],
    stamp: ['timestamp', '时间戳', '時間戳記', '時間戳'],
    body: ['prompt', '提示词', '提示', '提示語', '提示詞', '提示语'],
  },
}

function readHeader(header) {
  const names = header.map(value => value.trim().toLowerCase().replace(/[\s_-]/g, ''))
  const matches = []
  for (const [format, layout] of Object.entries(layouts)) {
    const indices = {}
    for (const [field, aliases] of Object.entries(layout)) {
      const index = names.findIndex(name => aliases.includes(name))
      if (index < 0 || names.some((name, i) => i !== index && aliases.includes(name))) break
      indices[field] = index
    }
    if (Object.keys(indices).length === Object.keys(layout).length) matches.push({ format, indices })
  }
  if (matches.length !== 1) throw new ImportError('无法唯一识别 Microsoft Copilot CSV 表头，请检查导出文件。')
  return matches[0]
}

function roleOf(name) {
  if (/^(human|user|人类|人類|用户|使用者|用戶|我)$/i.test(name)) return 'user'
  if (/^(ai|bot|copilot|microsoft copilot|assistant|助手|助理|机器人|機器人|人工智能)$/i.test(name)) return 'assistant'
  return 'unknown'
}

// Parse the date and clock separately so Date.parse cannot silently normalize invalid dates
// or apply the local computer's timezone to an unzoned timestamp.
function timestamp(value) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})[T ](.+)$/i.exec(value)
  const us = iso ? null : /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(.+)$/.exec(value)
  if (!iso && !us) return null
  const [year, month, day] = iso ? [+iso[1], +iso[2], +iso[3]] : [+us[3], +us[1], +us[2]]
  const clock = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(?:\s*(am|pm))?(?:\s*(?:Z|([+-])(\d{2}):?([0-5]\d)))?$/i.exec((iso || us)[4])
  if (!clock || !year) return null
  const [, hour, minute, second = '0', fraction = '', period, sign, zoneHours = '0', zoneMinutes = '0'] = clock
  if (+hour > 23 || (period && (iso || +hour < 1 || +hour > 12))) return null
  if (+zoneHours > 14 || (+zoneHours === 14 && +zoneMinutes)) return null
  const hours = period ? +hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0) : +hour
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  date.setUTCHours(hours, +minute, +second, +fraction.slice(0, 3).padEnd(3, '0'))
  const offset = (+zoneHours * 60 + +zoneMinutes) * (sign === '-' ? -1 : 1)
  return date.getTime() - offset * 60_000
}

function digest(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function parseMicrosoftCSV(bytes, classify, keepText = false) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maxBytes) throw new ImportError('请选择不超过 32 MiB 的 CSV 文件。')
  if (!isUtf8(bytes) || bytes.includes(0)) throw new ImportError('请使用 UTF-8 编码的 CSV 文件。')
  let header, count = 0, skipped = 0
  try {
    const rows = parse(bytes, {
      bom: true,
      skip_empty_lines: true,
      max_record_size: maxRecordSize,
      cast(value, context) {
        if (context.index >= maxColumns) throw new ImportError('CSV 列数超过 128 列。')
        return value
      },
      on_record(record) {
        if (!header) {
          header = readHeader(record)
          return null
        }
        if (++count > maxRows) throw new ImportError('CSV 数据超过 50000 条。')
        const { format, indices } = header
        const message = record[indices.body]
        if (!message.trim()) {
          skipped++
          return null
        }
        const promptOnly = format === 'C'
        const source = record[promptOnly ? indices.app : indices.title].trim()
        const name = promptOnly ? 'user' : record[indices.author].trim()
        const role = roleOf(name)
        const stamp = record[indices.stamp].trim()
        const time = timestamp(stamp)
        // The dashboard supplies no message IDs. Keep IDs independent of row order,
        // classification rules and text retention so overlapping exports can be merged.
        const id = digest(promptOnly ? 'prompt' : 'message', source, time ?? stamp,
          role === 'unknown' ? name : role, message.replace(/\r\n?/g, '\n'))
        const session = promptOnly || !source ? digest('single', id) : digest('conversation', source)
        const hits = classify(message)
        if (!Array.isArray(hits) || !hits.every(hit => typeof hit === 'string')) throw new ImportError('消息检查失败。')
        const text = keepText === true && !hits.length ? message : null
        return { id, session, time, role, hits, text }
      },
    })
    if (!header) throw new ImportError('CSV 缺少表头。')
    return { format: header.format, skipped, rows }
  } catch (error) {
    // Parser and classifier exceptions can include the entire input record.
    if (error instanceof ImportError) throw error
    if (error?.code === 'CSV_MAX_RECORD_SIZE') throw new ImportError('CSV 单条记录过长。')
    throw new ImportError('无法处理 CSV，请检查引号、列数和文件格式。')
  }
}
