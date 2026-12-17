import test from 'node:test'
import assert from 'node:assert/strict'
import {createTraceParser} from './github-traces.mjs'

const parseNew = () => createTraceParser(s => s.includes('private') ? 'redacted' : s)
const batch = (...spans) => ({resourceSpans: [{scopeSpans: [{spans}]}]})
const conversation = {'gen_ai.conversation.id': 'private-conversation'}
const calls = {'gen_ai.tool.name': 'read_file', 'gen_ai.tool.call.id': 'private-call'}
const tokens = {
  'gen_ai.usage.input_tokens': 100,
  'gen_ai.usage.output_tokens': '11',
  'gen_ai.usage.cache_read.input_tokens': 37,
  'gen_ai.usage.reasoning.output_tokens': 7
}

function span(op, fields = {}, overrides = {}) {
  return {
    traceId: 'private-trace', spanId: 'private-span-' + op, name: 'private-span-name',
    startTimeUnixNano: '1797408000999999999', endTimeUnixNano: '1797408001001999999',
    attributes: Object.entries({'gen_ai.operation.name': op, ...fields}).map(([key, v]) => ({
      key, value: typeof v === 'number' ? {intValue: String(v)} : {stringValue: v}
    })),
    ...overrides
  }
}

test('out-of-order tools and chats across scopes inherit the root conversation without counting its usage', () => {
  const parse = parseNew()
  const doc = batch(span('execute_tool', calls), span('chat', {
    ...tokens, 'gen_ai.request.model': 'demo', 'gen_ai.response.model': 'example/model-1.0',
    'gen_ai.response.id': 'private-response', 'gen_ai.input.messages': 'private-message'
  }))
  doc.resourceSpans.push({scopeSpans: [{spans: [span('invoke_agent', {...conversation, ...tokens})]}]})
  const result = parse(doc)
  assert.equal(result.accepted, 3)
  assert.equal(result.events.length, 1)
  assert.equal(result.usage.length, 1)
  const event = result.events[0]
  const row = result.usage[0]
  assert.match(event.id, /^[0-9a-f]{64}$/)
  assert.match(row.id, /^[0-9a-f]{64}$/)
  assert.match(row.session, /^gh-[0-9a-f]{32}$/)
  const common = {user: 'local', source: 'github-copilot', session: row.session, time: 1797408001001}
  assert.deepEqual(event, {...common, id: event.id, tool: 'read_file', ok: true, ms: 2, model: null, tokens: null})
  assert.deepEqual(row, {...common, id: row.id, model: 'example/model-1.0', input: 100,
    output: 11, cached: 37, reasoning: 7, total: 111})
  assert.ok(!JSON.stringify(result).includes('private'))
  const otherTrace = parse(batch(span('chat', {...conversation, ...tokens}, {traceId: 'trace-two'})))
  assert.equal(otherTrace.usage[0].session, row.session)
})

test('cross-batch correlation is isolated by trace and bounded, detached rows have stable fallback IDs', () => {
  const parse = parseNew()
  const tool = batch(span('execute_tool', calls))
  const [detached] = parse(tool).events
  const [chat] = parse(batch(span('chat', {...conversation, ...tokens}))).usage
  const [resolved] = parse(tool).events
  assert.notEqual(detached.session, chat.session)
  assert.equal(resolved.session, chat.session)
  assert.equal(resolved.id, detached.id)
  assert.deepEqual(parseNew()(tool).events[0], detached)
  const roots = Array.from({length: 2049}, (_, i) => span('invoke_agent', conversation, {traceId: 'other-' + i}))
  assert.equal(parse(batch(...roots)).accepted, roots.length)
  assert.deepEqual(parse(tool).events[0], detached)
})

test('repeated exports deduplicate by logical IDs and fall back to distinct span IDs', () => {
  const chat = span('chat', {...tokens, 'gen_ai.response.id': 'response-1'})
  const tool = span('execute_tool', calls)
  const second = span('chat', tokens, {spanId: 'unique'})
  const doc = batch(chat, {...chat, spanId: 'retry'}, tool, {...tool, spanId: 'retry'}, second,
    {...second, spanId: 'another'}, span('invoke_agent', tokens))
  const parse = parseNew()
  const result = parse(doc)
  assert.equal(result.accepted, 7)
  assert.equal(result.usage.length, 3)
  assert.equal(result.events.length, 1)
  assert.deepEqual(parse(doc), result)
  assert.deepEqual(parseNew()(doc), result)
})

test('invalid or missing usage stays null, zero is a count, usage never inferred from other spans', () => {
  const partial = span('chat', {
    'gen_ai.usage.input_tokens': 0, 'gen_ai.usage.output_tokens': '5.5',
    'gen_ai.usage.cache_read.input_tokens': '-3', 'gen_ai.usage.reasoning.output_tokens': '999999999999999999999',
    'gen_ai.request.model': 'demo-1'
  })
  const result = parseNew()(batch(partial, span('chat'), span('invoke_agent', tokens),
    span('execute_tool', {...tokens, ...calls}), span('other', tokens)))
  assert.equal(result.accepted, 4)
  assert.equal(result.usage.length, 1)
  const row = result.usage[0]
  assert.equal(row.model, 'demo-1')
  assert.equal(row.input, 0)
  for (const field of ['output', 'cached', 'reasoning', 'total']) assert.equal(row[field], null)
})

test('status, duration and privacy checks handle malformed and sensitive data', () => {
  const parse = parseNew()
  const failed = span('execute_tool', {
    'gen_ai.tool.name': 'private-tool', 'gen_ai.request.model': 'private-model',
    'gen_ai.tool.call.arguments': 'private-arguments'
  }, {status: {code: 2, message: 'private-message'}, endTimeUnixNano: '18446744073709551616'})
  const bad = span('execute_tool', {'gen_ai.tool.name': '<b>unsafe</b>', 'error.type': 'private-error'},
    {spanId: 'second', endTimeUnixNano: '1797408000000000000'})
  const [a, b] = parse(batch(failed, bad)).events
  assert.equal(a.ok, false)
  assert.equal(a.ms, null)
  assert.equal(a.time, 1797408000999)
  assert.equal(a.tool, 'redacted')
  assert.equal(a.model, 'redacted')
  assert.equal(b.ok, false)
  assert.equal(b.tool, 'redacted')
  assert.equal(b.ms, null)
  assert.ok(!JSON.stringify([a,b]).includes('private'))
  const malformed = batch(null, {}, {attributes: [null, {}]}, {...failed, startTimeUnixNano: []},
    {...failed, traceId: '00000000000000000000000000000000'})
  assert.deepEqual(parse(malformed), {events: [], usage: [], accepted: 2})
  for (const doc of [null, {}, {resourceSpans: [null, {scopeSpans: true}]}]) {
    assert.deepEqual(parse(doc), {events: [], usage: [], accepted: 0})
  }
})
