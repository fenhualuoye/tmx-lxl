import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMicrosoftCSV } from './ms-csv.mjs'

const a = 'Conversation,Time,Author,Message\n'
const b = 'CreatedAt,MessageContent,Author,ChatName\n'
const c = 'Timestamp,ClientApp,Prompt\n'
const clean = () => []
const read = (csv, keep = false, classify = clean) => parseMicrosoftCSV(Buffer.from(csv), classify, keep)

test('A handles UTF-8 BOM, reordered headers, CRLF, quoted multiline fields and blank messages', () => {
  const result = read('\uFEFF"Message", Author ,conversation,Extra,TIME\r\n' +
    '" 你好, ""World""\r\n第二行 ",Human,Sample,ignored,2026-04-12T11:12:13.9876543+08:00\r\n' +
    'reply,AI,Sample,ignored,2026-04-12 03:12:14\r\n' +
    '    ,User,Sample,ignored,\r\n\r\n', true)
  assert.equal(result.format, 'A')
  assert.equal(result.skipped, 1)
  assert.equal(result.rows.length, 2)
  const [first, second] = result.rows
  assert.equal(first.text, ' 你好, "World"\r\n第二行 ')
  assert.equal(first.time, Date.UTC(2026, 3, 12, 3, 12, 13, 987))
  assert.equal(second.time, Date.UTC(2026, 3, 12, 3, 12, 14))
  assert.equal(first.session, second.session)
  assert.notEqual(first.id, second.id)
  assert.deepEqual(result.rows.map(row => row.role), ['user', 'assistant'])
})

test('B withholds content by default and suppresses matches even when retaining clean text', () => {
  const csv = b + ',blocked-data,PrivateAuthor,PrivateTitle\n,clean-text,Bot,PrivateTitle'
  const classify = text => text.includes('blocked') ? ['合成规则'] : []
  const result = read(csv, false, classify)
  assert.equal(result.format, 'B')
  assert.doesNotMatch(JSON.stringify(result), /Private|blocked-data|clean-text/)
  const [unknown, assistant] = read(csv, true, classify).rows
  assert.deepEqual(unknown.hits, ['合成规则'])
  assert.equal(unknown.text, null)
  assert.equal(unknown.role, 'unknown')
  assert.equal(assistant.text, 'clean-text')
  assert.equal(assistant.role, 'assistant')
  assert.doesNotMatch(JSON.stringify([unknown, assistant]), /Private|blocked-data/)
  assert.equal(read(csv, 'false').rows[1].text, null)
})

test('IDs survive overlapping exports, changed rules, aliases, row order, EOL and timezone differences', () => {
  const first = read(a + 'topic,2026-06-03T00:05:00Z,Human,"a\r\nb"\ntopic,,Assistant,reply', true).rows[0]
  const overlap = read(b + ',other,Copilot,other\n6/2/2026 8:05 PM -0400,"a\nb",User,topic', false, () => ['规则']).rows[1]
  assert.match(first.id, /^[0-9a-f]{64}$/)
  assert.match(first.session, /^[0-9a-f]{64}$/)
  assert.equal(first.id, overlap.id)
  assert.equal(first.session, overlap.session)
  assert.notEqual(first.id, read(a + 'other,2026-06-03T00:05:00Z,Human,"a\nb"').rows[0].id)
})

test('C is prompt-only, with distinct opaque sessions per prompt and per app', () => {
  const csv = c + ',ExampleApp,question\n,ExampleApp,next\n,OtherApp,question'
  const result = read(csv)
  assert.equal(result.format, 'C')
  assert.deepEqual(result.rows.map(row => row.role), ['user', 'user', 'user'])
  assert.equal(new Set(result.rows.map(row => row.session)).size, 3)
  assert.doesNotMatch(JSON.stringify(result), /App|question|next/)
  assert.deepEqual(result.rows[1], read(c + ',ExampleApp,next').rows[0])
})

test('common Chinese headers and author aliases', () => {
  assert.equal(read('会话,时间,作者,消息\n测试,,用户,问').rows[0].role, 'user')
  assert.equal(read('创建时间,消息内容,作者,聊天名称\n,答,助手,测试').rows[0].role, 'assistant')
  assert.equal(read('时间戳,客户端应用,提示词\n,测试,问').format, 'C')
})

test('valid dates include epoch zero, AM/PM, offsets, leap day and timezone-free UTC', () => {
  const dateCases = [
    ['1970-01-01T00:00:00Z', 0],
    ['2/29/2024 12:01 AM', Date.UTC(2024, 1, 29, 0, 1)],
    ['2/29/2024 12:01 PM', Date.UTC(2024, 1, 29, 12, 1)],
    ['2/29/2024 4:30:21 +05:30', Date.UTC(2024, 1, 28, 23, 0, 21)],
    ['1/1/2026 17:01:04', Date.UTC(2026, 0, 1, 17, 1, 4)],
    ['2026-01-02T23:59:59.1-03:30', Date.UTC(2026, 0, 3, 3, 29, 59, 100)],
  ]
  for (const [stamp, expected] of dateCases) assert.equal(read(c + stamp + ',app,q').rows[0].time, expected, stamp)
})

test('empty and malformed times stay null, unknown authors remain unknown', () => {
  for (const stamp of ['', ' ', 'invalid', '2025-02-29T12:00Z', '2026-01-01T24:00:00Z', '2/30/2026 8:30',
    '12/2/2026 10:99', '13/1/2026 1:11', '12/2/2026 0:03 PM', '2026-03-04T04:05+15:00']) {
    const [row] = read(a + 'topic,' + stamp + ',,question').rows
    assert.equal(row.time, null, stamp)
    assert.equal(row.role, 'unknown')
  }
})

test('bad headers, malformed records, invalid encoding and classifier errors do not disclose input', () => {
  const privateValue = 'SYNTHETIC_PRIVATE'
  const safe = error => !String(error.stack).includes(privateValue) && !JSON.stringify(error).includes(privateValue)
  for (const csv of ['', 'name,value\n' + privateValue + ',x', a.trim() + ',Message\nx,,User,x,' + privateValue,
    a + 'topic,,User,' + privateValue + ',unexpected', a + 'topic,,User,"' + privateValue,
    a.trim() + ',' + c + 'topic,,User,x,,app,' + privateValue]) {
    assert.throws(() => read(csv), safe)
  }
  assert.throws(() => parseMicrosoftCSV(Buffer.from([0xff, 0xfe, 0x00]), clean), /UTF-8/)
  assert.throws(() => read(c + ',app,' + privateValue, true, text => { throw new Error(text) }), safe)
  assert.throws(() => read(c + ',app,' + privateValue, true, () => null), safe)
})

test('record limits include skipped messages and prevent partial imports', () => {
  assert.throws(() => read(c + ',app,\n'.repeat(50_001)), /50000/)
  assert.throws(() => read(c + ',app,' + 'x'.repeat(1024 * 1024 + 1)), /过长/)
  assert.throws(() => read(c + ','.repeat(129)), /128/)
})
