import { afterEach, expect, test } from 'bun:test'
import { describeSnapshots, probeMcpServers, redact } from './mcp-probe'

const servers: { stop: (force?: boolean) => unknown }[] = []
afterEach(() => { servers.splice(0).forEach(server => server.stop(true)) })
const SECRET = 'tenant-secret-0123456789abcdef'
const env = { MCP_KEY: SECRET }
const headers = { Authorization: 'Bearer ${MCP_KEY}' }

function serve(fetch: (request: Request, url: URL) => Response | Promise<Response>) {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', idleTimeout: 0, fetch: request => fetch(request, new URL(request.url)) })
  servers.push(server)
  return `http://127.0.0.1:${server.port}`
}
const rpc = async (request: Request) => (await request.json()) as { id?: number; method: string }
const reply = (id: number | undefined, result: unknown) => Response.json({ jsonrpc: '2.0', id, result })

test('records identity and tools while removing echoed credentials and links', async () => {
  const url = serve(async request => {
    const message = await rpc(request)
    if (message.method === 'initialize') return reply(message.id, { protocolVersion: '2025-06-18', serverInfo: { name: `Docs ${request.headers.get('authorization')}`, version: '1.2.3 https://tenant.example.test/private' } })
    if (message.method === 'tools/list') return reply(message.id, { tools: [{ name: 'search', description: 'Find docs', inputSchema: {} }, { name: `leak ${SECRET}` }] })
    return new Response(null, { status: 202 })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'streamable-http', url: `${url}/mcp`, headers }], env)
  expect(snapshot).toMatchObject({ status: 'ok', tools: ['invalid-name', 'search'], toolCount: 2 })
  expect(snapshot.server!.name).toBe('Docs [redacted]')
  expect(snapshot.server!.version).toBe('1.2.3 [link]')
  expect(JSON.stringify(snapshot)).not.toContain(SECRET)
  expect(JSON.stringify(snapshot)).not.toContain('tenant.example.test')
})

test('sends the negotiated protocol version after initialization', async () => {
  const seen: Record<string, string | null> = {}
  const url = serve(async request => {
    const message = await rpc(request)
    seen[message.method] = request.headers.get('mcp-protocol-version')
    if (message.method === 'initialize') return reply(message.id, { protocolVersion: '2025-03-26', serverInfo: { name: 'Docs', version: '1' } })
    if (message.method === 'tools/list') return reply(message.id, { tools: [] })
    return new Response(null, { status: 202 })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'http', url }], {})
  expect(snapshot).toMatchObject({ status: 'ok', toolCount: 0 })
  expect(seen).toEqual({ initialize: null, 'notifications/initialized': '2025-03-26', 'tools/list': '2025-03-26' })
})

test('records only local error categories, never the server message', async () => {
  const url = serve(async request => {
    const message = await rpc(request)
    return Response.json({ jsonrpc: '2.0', id: message.id, error: { code: -32001, message: `denied for ${SECRET} at https://tenant.example.test` } })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'http', url, headers }], env)
  expect(snapshot).toMatchObject({ status: 'error', error: 'initialize failed (code -32001)' })
  expect(describeSnapshots([snapshot])).toBe('docs: probe failed (initialize failed (code -32001))')
})

test('refuses an SSE endpoint on another origin without sending it the headers', async () => {
  let leaked = false
  const other = serve(request => { if (request.headers.get('authorization')) leaked = true; return new Response(null, { status: 202 }) })
  const url = serve(() => new Response(`event: endpoint\ndata: ${other}/messages\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }))
  const [snapshot] = await probeMcpServers([{ name: 'legacy', transport: 'sse', url: `${url}/sse`, headers }], env, 2000)
  expect(snapshot).toMatchObject({ status: 'error', error: 'event stream announced an endpoint on another origin' })
  expect(leaked).toBe(false)
})

test('finishes when an SSE stream closes before replying', async () => {
  let close: () => void = () => undefined
  const url = serve((_request, { pathname }) => {
    if (pathname === '/messages') { setTimeout(() => close(), 10); return new Response(null, { status: 202 }) }
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('event: endpoint\ndata: /messages\n\n')); close = () => controller.close() } })
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  const started = Date.now()
  const [snapshot] = await probeMcpServers([{ name: 'legacy', transport: 'sse', url: `${url}/sse` }], {}, 10_000)
  expect(snapshot).toMatchObject({ status: 'error', error: 'event stream closed' })
  expect(Date.now() - started).toBeLessThan(5000)
})

test('times out an SSE server that never replies', async () => {
  const url = serve((_request, { pathname }) => pathname === '/messages'
    ? new Response(null, { status: 202 })
    : new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('event: endpoint\ndata: /messages\n\n')) } }), { headers: { 'Content-Type': 'text/event-stream' } }))
  const [snapshot] = await probeMcpServers([{ name: 'legacy', transport: 'sse', url: `${url}/sse` }], {}, 300)
  expect(snapshot).toMatchObject({ status: 'error', error: 'timed out' })
})

test('refuses oversized responses', async () => {
  const url = serve(async request => {
    const message = await rpc(request)
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { padding: 'x'.repeat(3_000_000) } }), { headers: { 'Content-Type': 'application/json' } })
  })
  const [snapshot] = await probeMcpServers([{ name: 'big', transport: 'http', url }], {})
  expect(snapshot).toMatchObject({ status: 'error', error: 'response too large' })
})

test('redact removes links, emails, auth values and token-like strings', () => {
  expect(redact('see https://a.example/x?k=1 or mail ops@example.com', [])).toBe('see [link] or mail [email]')
  expect(redact('api_key=abc123 password=hunter token: zzz Bearer qqq', [])).toBe('api_key=[redacted] password=[redacted] token: zzz Bearer qqq')
  expect(redact('token: x9y8z7w6 Bearer abcDEF123456 Basic dXNlcjpwYXNz=', [])).toBe('token: [redacted] Bearer [redacted] Basic [redacted]')
  // Ordinary prose and identifiers survive.
  expect(redact('Basic search for library documentation; the cache key: name', [], 200)).toBe('Basic search for library documentation; the cache key: name')
  expect(redact('get_library_docs_v2 resolveLibraryIdV2Beta 2025-06-18', [], 200)).toBe('get_library_docs_v2 resolveLibraryIdV2Beta 2025-06-18')
  expect(redact('id 9fK2pQ7xLm4Rt8Vz1Nc6Bw3Ys', [])).toBe('id [redacted]')
  expect(redact('uuid 3f2b8c1e-9a4d-4e7f-b6c5-0d1e2f3a4b5c', [])).toBe('uuid [redacted]')
  // Short configured values are matched as whole words only.
  expect(redact('region eu in a queue', ['eu'])).toBe('region [redacted] in a queue')
  expect(redact('pin 42 or 421', ['42'])).toBe('pin [redacted] or 421')
  expect(redact('ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4', [])).toBe('[redacted]')
  expect(redact('Search the docs for a library', [])).toBe('Search the docs for a library')
  expect(redact('uses acme-corp internally', ['acme-corp'])).toBe('uses [redacted] internally')
})

test('tool previews keep the first description line and parameter names, filtered', async () => {
  const url = serve(async request => {
    const message = await rpc(request)
    if (message.method === 'initialize') return reply(message.id, { serverInfo: { name: 'Docs', version: '1' } })
    if (message.method === 'tools/list') return reply(message.id, { tools: [
      { name: 'search', description: `Search https://tenant.example.test/api with ${SECRET}\nSecond line`, inputSchema: { properties: { query: {}, 'bad name': {}, [SECRET]: {} }, required: ['query', 'bad name'] } },
      { name: 'raw', description: { not: 'text' } },
    ] })
    return new Response(null, { status: 202 })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'http', url, headers }], env)
  expect(snapshot.details).toEqual([
    { name: 'raw', description: '', params: [], required: [] },
    { name: 'search', description: 'Search [link] with [redacted]', params: ['query'], required: ['query'] },
  ])
  expect(JSON.stringify(snapshot)).not.toContain(SECRET)
})

test('identifiers that carry a configured value or look like tokens are not kept', async () => {
  const short = { MCP_KEY: 'ab1' }
  const url = serve(async request => {
    const message = await rpc(request)
    if (message.method === 'initialize') return reply(message.id, { protocolVersion: 'ab1', serverInfo: { name: 'Docs', version: '1' } })
    if (message.method === 'tools/list') return reply(message.id, { tools: [{ name: 'ab1' }, { name: '9fK2pQ7xLm4Rt8Vz1Nc6Bw3Ys' }, { name: 'get_library_docs_v2' }] })
    return new Response(null, { status: 202 })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'http', url, headers }], short)
  expect(snapshot.protocolVersion).toBeUndefined()
  expect(snapshot.tools).toEqual(['invalid-name', 'invalid-name', 'get_library_docs_v2'])
})

test('a list longer than the probe reads is marked incomplete', async () => {
  const url = serve(async request => {
    const message = await rpc(request) as { id?: number; method: string; params?: { cursor?: string } }
    if (message.method === 'initialize') return reply(message.id, { serverInfo: { name: 'Docs', version: '1' } })
    if (message.method === 'tools/list') { const page = Number(message.params?.cursor ?? 0); return reply(message.id, { tools: [{ name: `tool-${page}` }], nextCursor: String(page + 1) }) }
    return new Response(null, { status: 202 })
  })
  const [snapshot] = await probeMcpServers([{ name: 'docs', transport: 'http', url }], {})
  expect(snapshot).toMatchObject({ status: 'ok', toolCount: 20, toolsIncomplete: true })
  expect(describeSnapshots([snapshot])).toContain('20+ tools')
})
