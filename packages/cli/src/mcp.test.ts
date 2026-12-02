import { afterEach, expect, test } from 'bun:test'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { connectMerge } from './merge'
import { fitMcpTools, loadProfiles, mcpToolsPath, readMcpSetup, refreshMcpTools, setupMergeProfiles, snapshotProfile, validateMcpServers } from './runner/profiles'
import { readJson, writeJson } from './runner/files'
import { supervise, type Outcome } from './runner/supervisor'
import type { Catalog } from '../../../harbor/gateway/catalog'
import { MAX_MCP_TOOLS_TOTAL, MAX_PROFILES_WITH_TOOLS, mcpToolsBytes, validateProfiles, type McpTools, type RunnerProfile } from '../../../src/runners/protocol'

const directories: string[] = []
function state() { const path = mkdtempSync(join(tmpdir(), 'openeval-mcp-')); directories.push(path); return path }
afterEach(() => { directories.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })) })
const model = 'anthropic/test-model'
const catalog: Catalog = { schemaVersion: 1, fetchedAt: '2026-11-25T00:00:00Z', source: 'test', models: [
  { model, displayName: 'Test', creator: 'anthropic', vendors: [{ vendor: 'test', status: 'available', supportsToolCalling: true, supportsReasoning: false, contextWindow: null, maxOutputTokens: null, inputPerMillion: null, outputPerMillion: null, cacheReadPerMillion: null }] },
] }
const bundledTask = resolve(import.meta.dirname, '../runner-task')
const context7 = { name: 'context7', transport: 'streamable-http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer ${CONTEXT7_KEY}' } }
const files = { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'example-files-mcp'] }

async function worker() {
  const directory = state()
  await connectMerge(directory, 'merge-test-key', async () => catalog)
  const servers = join(directory, 'servers.json'), env = join(directory, 'mcp.env')
  writeFileSync(servers, JSON.stringify({ servers: [context7, files] }))
  writeFileSync(env, 'CONTEXT7_KEY="mcp-secret-value"\nUNRELATED=keep-on-worker\n')
  return { directory, servers, env }
}

test('MCP setups become separate approved profiles that publish only server names', async () => {
  const { directory, servers, env } = await worker()
  const [plain] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'])
  const [withMcp] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))
  expect(withMcp).not.toBe(plain)
  // Running setup again with the same servers keeps the existing approval.
  expect(setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))).toEqual([withMcp])
  const loaded = loadProfiles(join(directory, 'profiles.json'))
  const a = loaded.find(p => p.public.id === plain)!, b = loaded.find(p => p.public.id === withMcp)!
  expect(a.public.mcp).toBeUndefined()
  expect(b.public).toMatchObject({ agent: 'claude-code', model, mcp: ['context7', 'files'], title: 'Merge smoke: claude-code + MCP: context7, files' })
  expect(b.public.digest).not.toBe(a.public.digest)
  expect(JSON.stringify(b.public)).not.toContain('example.test')
  expect(JSON.stringify(b)).not.toContain('mcp-secret-value')
})

test('the supervisor passes only referenced MCP variables to Harbor and keeps them out of artifacts', async () => {
  const { directory, servers, env } = await worker()
  const [id] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))
  const profile = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!
  const fake = join(directory, 'fake-harbor')
  writeFileSync(fake, `#!/usr/bin/env node
const fs = require('node:fs');
const agent = JSON.parse(fs.readFileSync('harbor.json')).agents[0];
if (process.env.CONTEXT7_KEY !== 'mcp-secret-value') process.exit(3);
if (process.env.UNRELATED) process.exit(4);
if (agent.mcp_servers[0].headers.Authorization !== 'Bearer \${CONTEXT7_KEY}') process.exit(5);
fs.mkdirSync('jobs/evaluation/trial', {recursive:true});
fs.writeFileSync('jobs/evaluation/trial/config.json', JSON.stringify({agent}));
fs.writeFileSync('jobs/evaluation/trial/result.json', JSON.stringify({finished_at:new Date().toISOString(),task_name:'heval-setup', verifier_result:{rewards:{reward:1}}, agent_info:{name:agent.name, version:'test'}}));
`, { mode: 0o700 })
  const run = state()
  snapshotProfile(profile, run)
  writeJson(join(run, 'execution.json'), { claimId: 'test', harbor: fake, timeoutSeconds: 10, mcpEnvFile: profile.mcpEnvFile, mergeConnection: profile.mergeConnection })
  await supervise(run)
  const outcome = readJson<Outcome>(join(run, 'outcome.json'))
  expect(outcome.status).toBe('completed')
  expect(JSON.parse(outcome.json!).rows).toMatchObject([{ mcp: 'context7, files', stack: 'claude-code / test-model + context7, files' }])
  for (const file of ['outcome.json', 'harbor.json', 'execution.json']) expect(readFileSync(join(run, file), 'utf8')).not.toContain('mcp-secret-value')
})

test('MCP servers are checked before they reach Harbor', async () => {
  expect(validateMcpServers([files, context7], 'codex')).toEqual({ names: ['context7', 'files'], variables: ['CONTEXT7_KEY'] })
  expect(() => validateMcpServers([context7], 'pi')).toThrow('MCP headers need codex or claude-code')
  expect(() => validateMcpServers([files], 'deep-agents')).toThrow('cannot use MCP servers')
  expect(() => validateMcpServers([{ ...context7, headers: { Authorization: 'Bearer literal-token' } }], 'codex')).toThrow('MCP env file')
  expect(() => validateMcpServers([{ ...context7, headers: { Authorization: 'Bearer ${TOKEN:-fallback}' } }], 'codex')).toThrow('without defaults')
  expect(() => validateMcpServers([{ ...files, url: 'https://x.test' }], 'codex')).toThrow('not url or headers')
  expect(() => validateMcpServers([{ ...context7, url: 'https://user:pass@x.test' }], 'codex')).toThrow('without credentials')
  expect(() => validateMcpServers([files, files], 'codex')).toThrow('different name')
  expect(() => validateMcpServers([{ ...files, cwd: '/' }], 'codex')).toThrow('Unsupported MCP server field')
  expect(() => validateMcpServers([], 'codex')).toThrow('1 to 8')
  // Credentials stay out of plain-text profile files and away from provider variables.
  expect(() => validateMcpServers([{ ...context7, url: 'https://x.test/mcp?api_key=abc' }], 'codex')).toThrow('out of the url query')
  expect(() => validateMcpServers([{ ...context7, url: 'https://x.test/mcp?code=9fK2pQ7xLm4Rt8Vz1Nc6Bw3Ys' }], 'codex')).toThrow('out of the url query')
  expect(() => validateMcpServers([{ ...context7, url: 'https://x.test/mcp?ref=9fK2pQ7xLm4Rt8Vz1Nc6Bw3Ys' }], 'codex')).toThrow('out of the url query')
  expect(() => validateMcpServers([{ ...files, name: 'docs__archive' }], 'codex')).toThrow('without "__"')
  expect(validateMcpServers([{ ...context7, url: 'https://x.test/mcp?region=eu' }], 'codex').names).toEqual(['context7'])
  expect(() => validateMcpServers([{ ...context7, headers: { Authorization: 'Bearer sk-live-${SUFFIX}' } }], 'codex')).toThrow('whole Authorization credential')
  expect(() => validateMcpServers([{ ...context7, headers: { 'X-Api-Key': 'abc${KEY}' } }], 'codex')).toThrow('whole X-Api-Key credential')
  expect(validateMcpServers([{ ...context7, headers: { 'X-Api-Key': '${MCP_KEY}', 'X-Region': 'eu' } }], 'codex').variables).toEqual(['MCP_KEY'])
  expect(() => validateMcpServers([{ ...context7, headers: { Authorization: 'Bearer ${OPENAI_API_KEY}' } }], 'codex')).toThrow('reserved')
  expect(() => validateMcpServers([{ ...context7, headers: { Authorization: 'Bearer ${PATH}' } }], 'codex')).toThrow('reserved')

  const { directory, servers, env } = await worker()
  expect(() => setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers))).toThrow('Pass --mcp-env')
  writeFileSync(env, 'UNRELATED=1\n')
  expect(() => setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))).toThrow('does not set CONTEXT7_KEY')
  expect(() => setupMergeProfiles(directory, bundledTask, model, ['pi'], undefined, undefined, readMcpSetup(servers, env))).toThrow('MCP headers need')
})

test('refreshMcpTools records tool details without changing approval digests or leaking credentials', async () => {
  let seenAuth = ''
  const server = createServer((req, res) => {
    seenAuth = String(req.headers.authorization ?? '')
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const msg = JSON.parse(body || '{}') as { id?: number; method?: string }
      res.setHeader('content-type', 'application/json')
      if (msg.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'Context7', version: '4.7.3' } } }))
      } else if (msg.method === 'tools/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [
          { name: 'query-docs', description: '\nQuery up-to-date docs.\nSecond line omitted.', inputSchema: { type: 'object', properties: { libraryId: { type: 'string' }, query: { type: 'string' }, language: { type: 'string' } }, required: ['libraryId', 'query'] } },
          { name: 'resolve-library-id', description: 'Resolve package name.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
        ] } }))
      } else {
        res.statusCode = 202
        res.end()
      }
    })
  })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port
  try {
    const directory = state()
    await connectMerge(directory, 'merge-test-key', async () => catalog)
    const serversFile = join(directory, 'servers.json'), envFile = join(directory, 'mcp.env')
    writeFileSync(serversFile, JSON.stringify({ servers: [
      { name: 'context7', transport: 'streamable-http', url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: 'Bearer ${CONTEXT7_KEY}' } },
      files,
    ] }))
    writeFileSync(envFile, 'CONTEXT7_KEY="mcp-secret-value"\n')
    const [id] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(serversFile, envFile))
    const before = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!
    expect(before.public.mcpTools).toBeUndefined()

    await refreshMcpTools(join(directory, 'profiles.json'), [id])
    expect(seenAuth).toBe('Bearer mcp-secret-value')
    const after = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!
    expect(after.public.digest).toBe(before.public.digest)
    expect(after.public.mcpTools?.servers).toMatchObject([
      {
        name: 'context7', status: 'ok', server: { name: 'Context7', version: '4.7.3' },
        tools: [
          { name: 'query-docs', description: 'Query up-to-date docs.', params: ['libraryId', 'query', 'language'], required: ['libraryId', 'query'] },
          { name: 'resolve-library-id', description: 'Resolve package name.', params: ['query'], required: ['query'] },
        ],
      },
      { name: 'files', status: 'not-probed' },
    ])
    const savedRaw = readFileSync(mcpToolsPath(join(directory, 'profiles.json'), id), 'utf8')
    expect(savedRaw).not.toContain('mcp-secret-value')
    expect(savedRaw).not.toContain(`127.0.0.1:${port}`)
    expect(JSON.stringify(after.public)).not.toContain('mcp-secret-value')

    // A corrupt tool snapshot file never breaks profile loading.
    writeFileSync(mcpToolsPath(join(directory, 'profiles.json'), id), '{not-json')
    expect(loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!.public.mcpTools).toBeUndefined()
    // Nor does an unreadable one.
    rmSync(mcpToolsPath(join(directory, 'profiles.json'), id))
    mkdirSync(mcpToolsPath(join(directory, 'profiles.json'), id))
    expect(loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!.public.mcpTools).toBeUndefined()
  } finally {
    server.close()
  }
})

test('repeating setup with another --mcp-env file rotates it, and long server lists keep a valid title', async () => {
  const { directory, servers, env } = await worker()
  const [id] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))
  const rotated = join(directory, 'rotated.env')
  writeFileSync(rotated, 'CONTEXT7_KEY="rotated-secret"\n')
  expect(setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, rotated))).toEqual([id])
  expect(readJson<{ profiles: { id: string; mcpEnvFile?: string }[] }>(join(directory, 'profiles.json')).profiles.find(p => p.id === id)!.mcpEnvFile).toBe(rotated)

  const long = join(directory, 'long.json')
  writeFileSync(long, JSON.stringify({ servers: ['a', 'b', 'c'].map(letter => ({ name: letter.repeat(64), transport: 'stdio', command: 'npx' })) }))
  const [longId] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(long))
  const loaded = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === longId)!
  expect(loaded.public.title).toBe('Merge smoke: claude-code + MCP: 3 servers')
})

const bigTools = (tools: number): McpTools => ({ probedAt: '2026-12-02T00:00:00.000Z', servers: [{ name: 'docs', status: 'ok', toolsHash: 'a'.repeat(12), toolCount: tools,
  tools: Array.from({ length: 100 }, (_, i) => ({ name: `tool-${i}`, description: 'd'.repeat(300), params: Array.from({ length: 20 }, (_, j) => `param_${j}`), required: [] })) }] })

test('a worker\'s tool lists fit in one heartbeat together, keeping accurate counts', () => {
  const profiles = Array.from({ length: 28 }, (_, i) => ({ id: `p${i}`, mcp: ['docs'], mcpTools: bigTools(140) }))
  const fitted = fitMcpTools(profiles)
  expect(mcpToolsBytes(fitted).tools).toBeLessThanOrEqual(MAX_MCP_TOOLS_TOTAL)
  expect(fitted.every(p => p.mcpTools?.servers[0].toolCount === 140)).toBe(true)
  // A large catalog leaves less room: previews give way before the catalog does.
  const profile = (i: number): RunnerProfile => ({ id: `p${i}`, digest: 'a'.repeat(64), title: `Benchmark ${i}: claude-code / provider/model-with-a-long-name-${i} + MCP: docs`, benchmark: 'A benchmark with a descriptive name', agent: 'claude-code', model: `provider/model-with-a-long-name-${i}`, tasks: 50, attempts: 1, timeoutSeconds: 3600, setupCheck: false, taskSet: 'b'.repeat(64), vendor: 'vendor', maxAttempts: 3, runSettingsVersion: 1, mcp: ['docs'] })
  // Each preview is within the per-profile limit; together with 810 profiles they are not.
  const preview = bigTools(140); preview.servers[0].tools = preview.servers[0].tools!.slice(0, 80)
  const catalog = Array.from({ length: 810 }, (_, i) => ({ ...profile(i), ...(i < 5 ? { mcpTools: preview } : {}) }))
  const fittedCatalog = fitMcpTools(catalog)
  expect(mcpToolsBytes(fittedCatalog).total).toBeLessThanOrEqual(Math.max(MAX_PROFILES_WITH_TOOLS, mcpToolsBytes(catalog.map(p => ({ ...p, mcpTools: undefined }))).total))
  expect(() => validateProfiles(fittedCatalog)).not.toThrow()
  expect(() => validateProfiles(catalog)).toThrow('too large')
  // A small catalog is left alone.
  const small = [{ id: 'one', mcp: ['docs'], mcpTools: bigTools(2) }]
  expect(fitMcpTools(small)).toBe(small)
})

test('the backend and worker accept the same tool-list bounds', () => {
  const profile = (mcpTools: McpTools): RunnerProfile => ({ id: 'p', digest: 'a'.repeat(64), title: 't', benchmark: 'b', agent: 'claude-code', model: 'm', tasks: 1, attempts: 1, timeoutSeconds: 60, setupCheck: false, mcp: ['docs'], mcpTools })
  const tool = { name: 'search', description: 'Find docs', params: ['query'], required: ['query'] }
  const tools = (t: object, extra: object = {}): McpTools => ({ probedAt: '2026-12-02T00:00:00.000Z', servers: [{ name: 'docs', status: 'ok', toolCount: 1, tools: [{ ...tool, ...t }], ...extra }] })
  expect(() => validateProfiles([profile(tools({}))])).not.toThrow()
  expect(() => validateProfiles([profile(tools({ params: Array.from({ length: 21 }, (_, i) => `p${i}`) }))])).toThrow('Invalid MCP tool list')
  expect(() => validateProfiles([profile(tools({ description: 'x'.repeat(301) }))])).toThrow('Invalid MCP tool list')
  expect(() => validateProfiles([profile(tools({ required: ['missing'] }))])).toThrow('Invalid MCP tool list')
  expect(() => validateProfiles([profile(tools({}, { toolsHash: 'not-a-hash' }))])).toThrow('Invalid MCP tool list')
  expect(() => validateProfiles([profile(tools({}, { toolCount: 0 }))])).toThrow('Invalid MCP tool list')
})

test('a cancellation during the run-start probe stops the run before Harbor starts', async () => {
  const run = state()
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async request => {
    const message = await request.json() as { id?: number; method: string }
    if (message.method === 'initialize') writeFileSync(join(run, 'cancel'), '')
    return message.id === undefined ? new Response(null, { status: 202 }) : Response.json({ jsonrpc: '2.0', id: message.id, result: message.method === 'initialize' ? { serverInfo: { name: 'Docs', version: '1' } } : { tools: [] } })
  } })
  try {
    const { directory, servers, env } = await worker()
    writeFileSync(servers, JSON.stringify({ servers: [{ ...context7, url: `http://127.0.0.1:${server.port}/mcp` }] }))
    const [id] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(servers, env))
    const profile = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!
    const fake = join(directory, 'fake-harbor')
    writeFileSync(fake, `#!/bin/sh\ntouch "${join(run, 'harbor-ran')}"\n`, { mode: 0o700 })
    snapshotProfile(profile, run)
    writeJson(join(run, 'execution.json'), { claimId: 'test', harbor: fake, timeoutSeconds: 10, mcpEnvFile: profile.mcpEnvFile, mergeConnection: profile.mergeConnection })
    await supervise(run)
    expect(readJson<Outcome>(join(run, 'outcome.json')).status).toBe('cancelled')
    expect(existsSync(join(run, 'harbor-ran'))).toBe(false)
  } finally { server.stop(true) }
})

test('long MCP server lists keep a valid, distinct stack label in results', async () => {
  const { directory } = await worker()
  const long = join(directory, 'long.json')
  writeFileSync(long, JSON.stringify({ servers: ['a', 'b', 'c', 'd'].map(letter => ({ name: letter.repeat(64), transport: 'stdio', command: 'npx' })) }))
  const [id] = setupMergeProfiles(directory, bundledTask, model, ['claude-code'], undefined, undefined, readMcpSetup(long))
  const profile = loadProfiles(join(directory, 'profiles.json')).find(p => p.public.id === id)!
  const fake = join(directory, 'fake-harbor')
  writeFileSync(fake, `#!/usr/bin/env node
const fs = require('node:fs');
const agent = JSON.parse(fs.readFileSync('harbor.json')).agents[0];
fs.mkdirSync('jobs/evaluation/trial', {recursive:true});
fs.writeFileSync('jobs/evaluation/trial/config.json', JSON.stringify({agent}));
fs.writeFileSync('jobs/evaluation/trial/result.json', JSON.stringify({finished_at:new Date().toISOString(),task_name:'heval-setup', verifier_result:{rewards:{reward:1}}, agent_info:{name:agent.name, version:'test'}}));
`, { mode: 0o700 })
  const run = state()
  snapshotProfile(profile, run)
  writeJson(join(run, 'execution.json'), { claimId: 'test', harbor: fake, timeoutSeconds: 10, mergeConnection: profile.mergeConnection })
  await supervise(run)
  const outcome = readJson<Outcome>(join(run, 'outcome.json'))
  expect(outcome.status).toBe('completed')
  const [row] = JSON.parse(outcome.json!).rows
  expect(row.mcp).toMatch(/^4 MCP servers #[a-f0-9]{8}$/)
  expect(row.stack).toBe(`claude-code / test-model + ${row.mcp}`)
})
