import { createHash } from 'node:crypto'

/**
 * What an MCP server reported about itself when a run started. Remote servers
 * can change between runs, so each run records its own snapshot: the server's
 * self-reported name and version, its tool names, and a hash of the full tool
 * definitions (names, descriptions and input schemas) that the agent sees.
 *
 * Snapshots reach hosted reports, so everything a server controls is filtered
 * first: identifiers must look like identifiers, free text has links, configured
 * secrets and token-like strings removed, and errors are local categories that
 * never quote the server.
 */
export type McpSnapshot = {
  name: string
  transport: string
  status: 'ok' | 'error' | 'not-probed'
  server?: { name: string; version: string }
  protocolVersion?: string
  tools?: string[]
  /** How many tools the server listed; `tools` keeps at most 200 names. */
  toolCount?: number
  /** The server offered more pages of tools than the probe reads (20). */
  toolsIncomplete?: true
  /** First 12 hex characters of SHA-256 over the sorted tool definitions. */
  toolsHash?: string
  /** What the agent is told about each tool: first line of its description and its parameter names. */
  details?: { name: string; description: string; params: string[]; required: string[] }[]
  error?: string
}
type Server = { name: string; transport?: string; url?: string; headers?: Record<string, string> }
type Json = Record<string, unknown>

const PROTOCOL = '2025-06-18'
/** Largest probe response read into memory, per request or per event stream. */
export const MAX_PROBE_BYTES = 2_000_000
const reference = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g
/** MCP tool names are 1-128 characters from this set; a few servers also use `/`. */
const TOOL_NAME = /^[A-Za-z0-9_./-]{1,128}$/
/** Input-schema property names shown in the preview. */
const PARAM_NAME = /^[A-Za-z0-9_.$-]{1,64}$/

/** An error whose message was written here, never by the server, so it is safe to record. */
class ProbeError extends Error {}

const printable = (value: unknown, max: number) => typeof value === 'string' ? [...value].map(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c).join('').replace(/\s+/g, ' ').trim().slice(0, max) : ''
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const TOKEN_PREFIX = /^(?:(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{16,}|xox[abposr]-[\w-]{8,}|glpat-[\w-]{12,}|AKIA[A-Z0-9]{12,}|AIza[\w-]{20,}|ya29\.[\w.-]{8,}|eyJ[\w-]{8,}\.[\w-]{4,}.*)$/

/**
 * Whether a string is shaped like a key or token rather than a word or setting:
 * a known credential prefix, a long hex string, or a long run of letters and
 * digits that switches between upper case, lower case and digits as often as
 * random text does. Identifiers such as `get_library_docs_v2` or
 * `resolveLibraryIdV2Beta` are not.
 */
export function looksLikeToken(value: string): boolean {
  if (value.length < 8) return false
  if (TOKEN_PREFIX.test(value)) return true
  const alnum = value.replace(/[^A-Za-z0-9]/g, '')
  if (alnum.length >= 32 && /^[A-Fa-f0-9]+$/.test(alnum)) return true
  if (alnum.length < 20 || !/\d/.test(alnum) || !/[A-Za-z]/.test(alnum)) return false
  // Random text alternates letters and digits often, and has short lowercase runs; words do neither.
  let switches = 0
  for (let i = 1; i < alnum.length; i++) if ((alnum[i] <= '9') !== (alnum[i - 1] <= '9')) switches++
  if (switches / alnum.length >= 0.2) return true
  const lower = alnum.match(/[a-z]+/g) ?? []
  return /[A-Z]/.test(alnum) && lower.length > 0 && lower.join('').length / lower.length < 2.5
}

/**
 * The configured values a server must never echo into a report: header values,
 * their parts after an auth scheme, env values and the url. Short values are
 * matched as whole words so a region such as `eu` does not damage other words.
 */
export function secretsFor(headers: Record<string, string>, env: Record<string, string>, url = ''): string[] {
  const values = [...Object.values(headers), ...Object.values(headers).flatMap(value => value.split(/\s+/)), ...Object.values(env), url]
  return [...new Set(values.filter(value => value && !/^(bearer|basic|token)$/i.test(value)))].sort((a, b) => b.length - a.length)
}

/**
 * Remove what could identify an account or grant access from server-written
 * text: configured values, links, email addresses, credentials written as
 * `key=value` or after an auth scheme, and token-shaped strings. Input is
 * bounded first so long server text cannot stall the worker.
 */
export function redact(value: unknown, secrets: string[], max = 120): string {
  let out = typeof value === 'string' ? value.slice(0, Math.min(Math.max(max * 4, 512), 2048)) : ''
  for (const secret of secrets) {
    const pattern = escapeRegExp(secret)
    out = out.replace(new RegExp(secret.length >= 8 ? pattern : `(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, 'g'), '[redacted]')
  }
  out = out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi, '[link]')
    .replace(/\bwww\.[^\s"'<>)]+/gi, '[link]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    // `password=…` is a credential; `key: value` only when the value looks like one.
    .replace(/\b(api[-_ ]?key|apikey|access[-_ ]?token|auth[-_ ]?token|token|secret|password|passwd|pwd|key)(\s*=\s*|\s*:\s*)([^\s,;]+)/gi, (match, name: string, separator: string, credential: string) =>
      separator.includes('=') || /\d/.test(credential) || credential.length >= 16 || looksLikeToken(credential) ? `${name}${separator}[redacted]` : match)
    .replace(/\b(bearer|basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi, (match, scheme: string, space: string, credential: string) =>
      /[\d=]/.test(credential) || /[A-Z]/.test(credential.slice(1)) ? `${scheme}${space}[redacted]` : match)
    .replace(/[A-Za-z0-9+/=_.~-]{8,}/g, run => looksLikeToken(run) ? '[redacted]' : run)
  return printable(out, max)
}

/** Read a response body, refusing one larger than the probe limit. */
async function readLimited(res: Response): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let size = 0, body = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return body + decoder.decode()
    size += value.byteLength
    if (size > MAX_PROBE_BYTES) { await reader.cancel().catch(() => undefined); throw new ProbeError('response too large') }
    body += decoder.decode(value, { stream: true })
  }
}

/** Parse a JSON-RPC response from a JSON body or an SSE stream body. */
function messages(body: string, contentType: string): Json[] {
  if (contentType.includes('text/event-stream')) {
    return body.split(/\r?\n\r?\n/).flatMap(event => {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      try { return data ? [JSON.parse(data) as Json] : [] } catch { return [] }
    })
  }
  try {
    const parsed = JSON.parse(body) as Json | Json[]
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(message => message && typeof message === 'object')
  } catch { throw new ProbeError('invalid response') }
}

/** Record a JSON-RPC error by its numeric code only; the message is server-written. */
function rpcError(method: string, error: unknown): ProbeError {
  const code = error && typeof error === 'object' ? (error as Json).code : undefined
  return new ProbeError(`${method} failed${Number.isSafeInteger(code) ? ` (code ${code})` : ''}`)
}

function result(method: string, message: Json): Json {
  if (message.error) throw rpcError(method, message.error)
  if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) throw new ProbeError(`invalid reply to ${method}`)
  return message.result as Json
}

/** Streamable HTTP: one POST per request, with an optional session header. */
async function streamable(url: string, headers: Record<string, string>, signal: AbortSignal) {
  let session: string | undefined, negotiated: string | undefined
  let id = 0
  // After initialization every request names the negotiated protocol version.
  const common = () => ({ ...headers, ...(session ? { 'Mcp-Session-Id': session } : {}), ...(negotiated ? { 'MCP-Protocol-Version': negotiated } : {}) })
  const send = async (method: string, params: Json, notification = false) => {
    const res = await fetch(url, { method: 'POST', signal, redirect: 'error', headers: { ...common(), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notification ? {} : { id: ++id }) }) })
    session = res.headers.get('mcp-session-id') ?? session
    if (!res.ok) { await res.body?.cancel().catch(() => undefined); throw new ProbeError(`HTTP ${res.status} for ${method}`) }
    if (notification) { await res.body?.cancel().catch(() => undefined); return {} }
    const reply = messages(await readLimited(res), res.headers.get('content-type') ?? '').find(message => message.id === id)
    if (!reply) throw new ProbeError(`no reply to ${method}`)
    const value = result(method, reply)
    if (method === 'initialize') negotiated = typeof value.protocolVersion === 'string' && /^[\w.-]{1,32}$/.test(value.protocolVersion) ? value.protocolVersion : PROTOCOL
    return value
  }
  const close = async () => { if (session) await fetch(url, { method: 'DELETE', signal, redirect: 'error', headers: common() }).then(res => res.body?.cancel()).catch(() => undefined) }
  return { send, close }
}

/**
 * Legacy SSE: requests are POSTed to an endpoint the event stream announces;
 * replies arrive on the stream. The endpoint must be on the server's own
 * origin, because every request to it carries the configured headers.
 */
async function sse(url: string, headers: Record<string, string>, signal: AbortSignal) {
  const res = await fetch(url, { signal, redirect: 'error', headers: { ...headers, Accept: 'text/event-stream' } })
  if (!res.ok || !res.body) { await res.body?.cancel().catch(() => undefined); throw new ProbeError(`HTTP ${res.status} opening the event stream`) }
  const origin = new URL(url).origin
  const reader = res.body.getReader(), decoder = new TextDecoder()
  let buffer = '', size = 0
  let endpoint: string | undefined, failure: ProbeError | undefined
  const pending = new Map<number, { done: (message: Json) => void; fail: (error: Error) => void }>()
  const stop = (error: ProbeError) => {
    failure ??= error
    for (const waiter of pending.values()) waiter.fail(failure)
    pending.clear()
  }
  const onAbort = () => { stop(new ProbeError('timed out')); void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', onAbort, { once: true })
  let announced: () => void = () => undefined
  const ready = new Promise<void>(done => { announced = done })
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      size += value.byteLength
      if (size > MAX_PROBE_BYTES) throw new ProbeError('response too large')
      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop() ?? ''
      for (const event of events) {
        const lines = event.split(/\r?\n/)
        const kind = lines.find(line => line.startsWith('event:'))?.slice(6).trim() ?? 'message'
        const data = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (kind === 'endpoint') {
          let target: URL | undefined
          try { target = new URL(data, url) } catch { /* invalid below */ }
          if (!target || target.origin !== origin) throw new ProbeError('event stream announced an endpoint on another origin')
          endpoint = target.toString()
          announced()
        } else {
          let message: Json | undefined
          try { message = JSON.parse(data) as Json } catch { /* not JSON-RPC */ }
          const waiter = message && typeof message === 'object' ? pending.get(message.id as number) : undefined
          if (waiter) { pending.delete(message!.id as number); waiter.done(message!) }
        }
      }
    }
  })().then(
    () => stop(new ProbeError('event stream closed')),
    error => stop(error instanceof ProbeError ? error : new ProbeError(signal.aborted ? 'timed out' : 'event stream failed')),
  ).finally(() => { signal.removeEventListener('abort', onAbort); announced() })
  const close = async () => { stop(new ProbeError('closed')); await reader.cancel().catch(() => undefined); await pump }
  await ready
  if (!endpoint) { await close(); throw failure ?? new ProbeError('event stream closed') }
  let id = 0
  const send = async (method: string, params: Json, notification = false) => {
    if (failure) throw failure
    const current = notification ? undefined : ++id
    const reply = current === undefined ? undefined : new Promise<Json>((done, fail) => pending.set(current, { done, fail }))
    // Attach a handler now so a stream failure before we await is not unhandled.
    reply?.catch(() => undefined)
    const post = await fetch(endpoint!, { method: 'POST', signal, redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(current === undefined ? {} : { id: current }) }) })
    await post.body?.cancel().catch(() => undefined)
    if (!post.ok) { if (current !== undefined) pending.delete(current); throw new ProbeError(`HTTP ${post.status} for ${method}`) }
    if (!reply) return {}
    return result(method, await reply)
  }
  return { send, close }
}

async function probe(server: Server, env: Record<string, string>, timeoutMs: number): Promise<McpSnapshot> {
  const transport = server.transport === 'http' ? 'streamable-http' : server.transport ?? 'sse'
  const base = { name: server.name, transport }
  if (transport === 'stdio') return { ...base, status: 'not-probed', error: 'stdio servers start inside the task container' }
  const headers = Object.fromEntries(Object.entries(server.headers ?? {}).map(([key, value]) => [key, value.replace(reference, (_, name: string) => env[name] ?? '')]))
  // Never let a server echo what we sent it into a report.
  const secrets = secretsFor(headers, env, server.url)
  // An identifier is kept only if filtering would leave it unchanged.
  const safe = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value) && redact(value, secrets, 256) === value
  const toolName = (value: unknown) => safe(value, TOOL_NAME) ? value : 'invalid-name'
  const signal = AbortSignal.timeout(timeoutMs)
  let client: Awaited<ReturnType<typeof streamable>> | undefined
  try {
    client = transport === 'sse' ? await sse(server.url!, headers, signal) : await streamable(server.url!, headers, signal)
    const init = await client.send('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'openeval-runner', version: '1' } })
    await client.send('notifications/initialized', {}, true)
    const tools: Json[] = []
    let cursor: string | undefined
    for (let page = 0; page < 20; page++) {
      const result = await client.send('tools/list', cursor ? { cursor } : {})
      if (Array.isArray(result.tools)) tools.push(...(result.tools as unknown[]).filter((tool): tool is Json => !!tool && typeof tool === 'object' && !Array.isArray(tool)))
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined
      if (!cursor) break
    }
    const info = (init.serverInfo && typeof init.serverInfo === 'object' ? init.serverInfo : {}) as Json
    const definitions = tools.map(tool => ({ name: tool.name, description: tool.description ?? null, inputSchema: tool.inputSchema ?? null })).sort((a, b) => String(a.name).localeCompare(String(b.name)))
    return {
      ...base, status: 'ok',
      server: { name: redact(info.name, secrets, 64) || 'unknown', version: redact(info.version, secrets, 64) || 'unknown' },
      ...(safe(init.protocolVersion, /^[\w.-]{1,32}$/) ? { protocolVersion: init.protocolVersion } : {}),
      tools: definitions.map(tool => toolName(tool.name)).slice(0, 200),
      toolCount: definitions.length,
      ...(cursor ? { toolsIncomplete: true as const } : {}),
      toolsHash: createHash('sha256').update(JSON.stringify(definitions)).digest('hex').slice(0, 12),
      // What the agent is told about each tool, filtered like everything else a server writes.
      details: definitions.slice(0, 100).map(tool => {
        const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema) ? tool.inputSchema as Json : {}
        const properties = schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties as Json : {}
        const params = Object.keys(properties).filter(name => safe(name, PARAM_NAME)).slice(0, 20)
        const required = Array.isArray(schema.required) ? [...new Set((schema.required as unknown[]).filter((name): name is string => typeof name === 'string' && params.includes(name)))] : []
        return { name: toolName(tool.name), description: typeof tool.description === 'string' ? redact(tool.description.trim().split('\n')[0], secrets, 300) : '', params, required }
      }),
    }
  } catch (error) {
    // Only locally written messages are recorded: server text, headers and URLs can carry credentials.
    return { ...base, status: 'error', error: signal.aborted ? 'timed out' : error instanceof ProbeError ? error.message : 'unreachable' }
  } finally { await client?.close().catch(() => undefined) }
}

/** Snapshot every configured server. A failed probe is recorded, not fatal: the agent may still reach it. */
export function probeMcpServers(servers: Server[], env: Record<string, string>, timeoutMs = 20_000): Promise<McpSnapshot[]> {
  return Promise.all(servers.map(server => probe(server, env, timeoutMs)))
}

/** One short line per server, e.g. `context7: Context7 1.2.3, 2 tools #3f9a2c1b4d5e`. */
export function describeSnapshots(snapshots: McpSnapshot[]): string {
  return snapshots.map(s => {
    if (s.status !== 'ok') return `${s.name}: ${s.status === 'not-probed' ? 'not probed (stdio)' : `probe failed (${s.error})`}`
    const count = s.toolCount ?? s.tools?.length ?? 0
    return `${s.name}: ${s.server?.name ?? 'unknown'} ${s.server?.version ?? 'unknown'}, ${count}${s.toolsIncomplete ? '+' : ''} ${count === 1 && !s.toolsIncomplete ? 'tool' : 'tools'} #${s.toolsHash}`
  }).join('; ').slice(0, 256)
}
