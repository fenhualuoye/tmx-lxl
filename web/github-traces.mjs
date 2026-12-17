import {createHash} from 'node:crypto'

const source = 'github-copilot'
const hash = (...parts) => createHash('sha256').update(JSON.stringify([source, ...parts])).digest('hex')
const list = value => Array.isArray(value) ? value : []
const operations = new Set(['invoke_agent', 'chat', 'execute_tool'])
const keys = new Set([
  'gen_ai.operation.name', 'gen_ai.conversation.id', 'gen_ai.request.model', 'gen_ai.response.model',
  'gen_ai.tool.name', 'gen_ai.tool.call.id', 'gen_ai.response.id', 'error.type',
  'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens',
  'gen_ai.usage.cache_read.input_tokens', 'gen_ai.usage.reasoning.output_tokens'
])

function attributes(items) {
  const attrs = Object.create(null)
  for (const attr of list(items)) {
    if (!keys.has(attr?.key)) continue
    const v = attr.value
    attrs[attr.key] = v?.stringValue ?? v?.intValue ?? v?.doubleValue
  }
  return attrs
}

function identifier(value) {
  return typeof value === 'string' && value.length <= 512 && value.trim() ? value : null
}

function tracePart(value) {
  const id = identifier(value)
  if (!id || /^0+$/.test(id)) return null
  return /^[a-f0-9]+$/i.test(id) ? id.toLowerCase() : id
}

function count(value) {
  if (typeof value === 'string' && /^\d{1,15}$/.test(value)) return Number(value)
  return Number.isSafeInteger(value) && value >= 0 && value < 1e15 ? value : null
}

function nanos(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (!/^\d{1,20}$/.test(String(value))) return null
  const n = BigInt(value)
  return n >= 1000000n && n <= 18446744073709551615n ? n : null
}

function usageCounts(a) {
  const input = count(a['gen_ai.usage.input_tokens'])
  const output = count(a['gen_ai.usage.output_tokens'])
  const cached = count(a['gen_ai.usage.cache_read.input_tokens'])
  const reasoning = count(a['gen_ai.usage.reasoning.output_tokens'])
  if ([input, output, cached, reasoning].every(v => v === null)) return null
  // Cache and reasoning counts are breakdowns of input and output respectively.
  const total = input === null || output === null ? null : input + output
  return {input, output, cached, reasoning, total}
}

export function createTraceParser(sanitize, onRoot=null) {
  // Retain only hashes between requests. No span payloads or prompts enter the cache.
  const sessions = new Map()
  function label(raw) {
    if (typeof raw !== 'string' || !raw) return null
    if (raw.length > 96) return 'redacted'
    const text = sanitize(raw)
    return typeof text === 'string' && /^[a-z0-9_-][a-z0-9_.-]*(?:[/:][a-z0-9_-][a-z0-9_.-]*)?$/i.test(text)
      && text.length <= 96 ? text : 'redacted'
  }

  return function parse(doc) {
    const batch = new Map()
    const spans = []
    for (const group of list(doc?.resourceSpans)) {
      const resourceId = identifier(attributes(group?.resource?.attributes)['gen_ai.conversation.id'])
      for (const scope of list(group?.scopeSpans)) {
        for (const span of list(scope?.spans)) {
          const a = attributes(span?.attributes)
          const op = a['gen_ai.operation.name']
          if (!operations.has(op)) continue
          const traceId = tracePart(span.traceId)
          const trace = traceId && hash('trace', traceId)
          const conversation = identifier(a['gen_ai.conversation.id']) ?? resourceId
          const session = conversation && 'gh-' + hash('conversation', conversation).slice(0, 32)
          if (trace && session) batch.set(trace, session)
          spans.push({span, a, op, trace, session})
        }
      }
    }

    // Resolve the whole batch first. Root spans often arrive after child spans.
    const events = new Map()
    const usage = new Map()
    for (const item of spans) {
      const {span, a, op, trace} = item
      // Resolve the root against the same hashed session as tool and model spans.
      const session = item.session ?? batch.get(trace) ?? sessions.get(trace)
        ?? (trace && 'gh-' + trace.slice(0, 32))
      if (!session) continue
      const start = nanos(span.startTimeUnixNano)
      const end = nanos(span.endTimeUnixNano)
      const stamp = end ?? start
      if (stamp === null) continue
      const time = Number(stamp / 1000000n)
      const turn = trace || null
      if (op === 'invoke_agent') {
        if (onRoot && turn && !tracePart(span.parentSpanId)) {
          const attrs=Object.fromEntries(list(span.attributes).filter(x=>['gen_ai.input.messages','gen_ai.output.messages'].includes(x.key)).map(x=>[x.key,x.value?.stringValue]))
          onRoot({session,turn,start:Number((start??stamp)/1000000n),end:time,attrs})
        }
        continue
      }
      const chat = op === 'chat'
      const logicalId = identifier(a[chat ? 'gen_ai.response.id' : 'gen_ai.tool.call.id'])
      const spanId = tracePart(span.spanId)
      const model = label(a['gen_ai.response.model']) ?? label(a['gen_ai.request.model'])
      const tool = chat ? null : label(a['gen_ai.tool.name'])
      // A retry can acquire a conversation ID later. Keep the row ID stable in that case.
      const key = logicalId ? ['logical', logicalId] : spanId ? ['span', spanId]
        : ['time', start?.toString(), end?.toString(), tool, model]
      const id = hash(op, trace ?? session, key)
      const common = {id, user: 'local', source, session, time, model, ...(onRoot&&turn?{turn}:{})}
      if (chat) {
        const counts = usageCounts(a)
        if (counts) usage.set(id, {...common, ...counts})
      } else if (tool) {
        const ok = !a['error.type'] && ![2, '2', 'ERROR', 'STATUS_CODE_ERROR'].includes(span.status?.code)
        const ms = start !== null && end !== null && end >= start ? Number(end - start) / 1e6 : null
        events.set(id, {...common, tool, ok, ms, tokens: null})
      }
    }
    for (const [trace, session] of batch) {
      sessions.delete(trace)
      sessions.set(trace, session)
      if (sessions.size > 2048) sessions.delete(sessions.keys().next().value)
    }
    return {events: [...events.values()], usage: [...usage.values()], accepted: spans.length}
  }
}
