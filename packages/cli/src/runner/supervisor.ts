import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { exportJob } from '../../../../harbor/report/trials'
import { parseReport } from '../../../../src/reports/format'
import { readJson, writeJson } from './files'
import { mergeEnvironment } from '../merge'
import { sampleMonitoring } from './monitoring'
import { bundledAdapters } from './bundled-adapters'
import { readMcpEnv, validateMcpServers } from './profiles'
import { describeSnapshots, probeMcpServers, type McpSnapshot } from './mcp-probe'

const exec = promisify(execFile)
export type Execution = { claimId: string; harbor: string; timeoutSeconds: number; envFile?: string; mcpEnvFile?: string; mergeConnection?: string }
export type Outcome = { status: 'completed' | 'failed' | 'cancelled' | 'interrupted'; json?: string; message?: string }
export function processKey(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (fields[0] === 'Z') return null
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${fields[19]}`
  } catch { return null }
}
export function supervisorAlive(directory: string) {
  try { const state = readJson<{ pid: number; key: string }>(join(directory, 'supervisor.json')); return processKey(state.pid) === state.key } catch { return false }
}

/** Restrict cleanup to Compose projects named by this run's actual Harbor trial configs. */
export async function cleanupRun(directory: string) {
  const job = join(directory, 'jobs/evaluation')
  if (!existsSync(job)) return
  const prefixes = readdirSync(job, { withFileTypes: true }).filter(e => e.isDirectory()).flatMap(e => {
    try {
      const trial = readJson<{ trial_name: string }>(join(job, e.name, 'config.json')).trial_name
      if (trial !== e.name || !/^[a-zA-Z0-9_-]{1,140}$/.test(trial)) return []
      return [`${trial.toLowerCase()}__`]
    } catch { return [] }
  })
  if (!prefixes.length) return
  const args = { timeout: 20_000, maxBuffer: 1_000_000 }
  const containers = (await exec('docker', ['ps', '-a', '--filter', 'label=com.docker.compose.project', '--format', '{{.ID}} {{.Label "com.docker.compose.project"}}'], args)).stdout.trim().split('\n')
  for (const line of containers) {
    const [id, project] = line.split(' ')
    if (project && prefixes.some(p => project.startsWith(p))) await exec('docker', ['rm', '-f', id], args)
  }
  for (const kind of ['network', 'volume']) {
    const items = (await exec('docker', [kind, 'ls', '--filter', 'label=com.docker.compose.project', '--format', '{{.Name}}'], args)).stdout.trim().split('\n').filter(Boolean)
    for (const name of items) {
      const inspected = JSON.parse((await exec('docker', [kind, 'inspect', name], args)).stdout) as { Labels?: Record<string, string> }[]
      const project = inspected[0]?.Labels?.['com.docker.compose.project']
      if (project && prefixes.some(p => project.startsWith(p))) await exec('docker', [kind, 'rm', name], args)
    }
  }
}

/** Explicit operator recovery after an orphaned execution; never used to retry a claim. */
export async function recoverRun(directory: string) {
  if (!existsSync(join(directory, 'cleanup-required.json'))) throw new Error('This run has no pending cleanup marker.')
  if (supervisorAlive(directory)) throw new Error('The supervisor is still running. Cancel the evaluation in OpenEval and wait for it to stop.')
  const path = join(directory, 'harbor-process.json')
  if (existsSync(path)) {
    const { pid, key } = readJson<{ pid: number; key: string }>(path)
    if (key && processKey(pid) === key) {
      try { process.kill(-pid, 'SIGINT') } catch { /* already exited */ }
      const deadline = Date.now() + 20_000
      while (processKey(pid) === key && Date.now() < deadline) await new Promise(done => setTimeout(done, 250))
      if (processKey(pid) === key) { try { process.kill(-pid, 'SIGKILL') } catch { /* exited */ } }
    }
  }
  await cleanupRun(directory)
}

/** Verified rows, labelled with the MCP snapshot taken when the run started. */
function exportRows(directory: string) {
  const raw = exportJob(join(directory, 'jobs/evaluation'), null, { verifiedOnly: true })
  const path = join(directory, 'mcp-snapshot.json')
  if (!existsSync(path)) return raw
  const label = describeSnapshots(readJson<McpSnapshot[]>(path))
  return { ...raw, rows: raw.rows.map(row => row.mcp ? { ...row, mcpServers: label } : row) }
}

export async function supervise(directory: string) {
  const input = readJson<Execution>(join(directory, 'execution.json'))
  // This marker is never removed: the same claim can never start twice, even after a crash.
  try { mkdirSync(join(directory, 'started'), { mode: 0o700 }) } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return; throw e }
  writeJson(join(directory, 'supervisor.json'), { pid: process.pid, key: processKey(process.pid) })
  if (existsSync(join(directory, 'cancel'))) { writeJson(join(directory, 'outcome.json'), { status: 'cancelled', message: 'Cancelled before Harbor started.' }); return }
  let outcome: Outcome = { status: 'failed', message: 'Harbor did not produce a complete result. Inspect local logs on the machine.' }
  let child: ReturnType<typeof spawn> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let terminate: (() => void) | undefined
  let cancelled = false, timedOut = false, stopping = false
  const log = openSync(join(directory, 'harbor.log'), 'a', 0o600)
  sampleMonitoring(directory)
  const monitorTimer = setInterval(() => sampleMonitoring(directory), 5000)
  const deadline = Date.now() + input.timeoutSeconds * 1000
  try {
    // Do not inherit the daemon's cloud credential or unrelated host credentials.
    const env = Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'SSH_AUTH_SOCK'].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : []))
    if (input.mergeConnection) {
      if (input.envFile) throw new Error('Merge runs must not override the saved connection with envFile.')
      const config = readJson<{ agents: { name: string }[] }>(join(directory, 'harbor.json'))
      Object.assign(env, mergeEnvironment(input.mergeConnection, config.agents[0].name))
    }
    // Harbor fills `${NAME}` in MCP headers from its environment. Pass only the
    // variables this run's headers reference, read at launch.
    const agent = readJson<{ agents?: { name: string; mcp_servers?: unknown }[] }>(join(directory, 'harbor.json')).agents?.[0]
    const mcpVariables = agent?.mcp_servers === undefined ? [] : validateMcpServers(agent.mcp_servers, agent.name).variables
    const mcpEnv = mcpVariables.length ? input.mcpEnvFile ? readMcpEnv(input.mcpEnvFile, mcpVariables) : undefined : {}
    if (!mcpEnv) throw new Error('MCP headers need an MCP env file.')
    // Never let an MCP token replace a provider or process setting (or receive one).
    const envFileNames = input.envFile && existsSync(input.envFile) ? [...readFileSync(input.envFile, 'utf8').matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)].map(match => match[1]) : []
    const colliding = Object.keys(mcpEnv).filter(name => name in env || envFileNames.includes(name) || name === 'PYTHONPATH' || name === 'HARBOR_TELEMETRY')
    if (colliding.length) throw new Error(`MCP header variables ${colliding.join(', ')} collide with the run environment. Rename them in the MCP servers file and env file, then run setup again.`)
    Object.assign(env, mcpEnv)
    // Record which MCP server versions and tool definitions this run evaluates.
    // The probe counts against the approved time, and a cancellation during it is honoured.
    if (Array.isArray(agent?.mcp_servers)) {
      writeJson(join(directory, 'mcp-snapshot.json'), await probeMcpServers(agent.mcp_servers as never, mcpEnv))
      if (existsSync(join(directory, 'cancel'))) { cancelled = true; outcome = { status: 'cancelled', message: 'Cancelled before Harbor started.' }; return }
      if (Date.now() >= deadline) { timedOut = true; outcome = { status: 'failed', message: 'The approved evaluation time limit was reached before Harbor started.' }; return }
    }
    const args = ['run', '--config', join(directory, 'harbor.json')]
    if (input.envFile) args.push('--env-file', input.envFile)
    child = spawn(input.harbor, args, { cwd: directory, env: { ...env, PYTHONPATH: bundledAdapters(), HARBOR_TELEMETRY: '0' }, detached: true, stdio: ['ignore', log, log] })
    const pid = child.pid
    if (pid) writeJson(join(directory, 'harbor-process.json'), { pid, key: processKey(pid) })
    const stop = () => {
      if (stopping || !pid) return
      stopping = true
      try { process.kill(-pid, 'SIGINT') } catch { /* already exited */ }
      killTimer = setTimeout(() => { try { process.kill(-pid, 'SIGKILL') } catch { /* exited */ } }, 20_000)
    }
    terminate = () => { cancelled = true; stop() }
    process.once('SIGTERM', terminate)
    process.once('SIGINT', terminate)
    timer = setInterval(() => {
      if (existsSync(join(directory, 'cancel'))) { cancelled = true; stop() }
      else if (Date.now() >= deadline) { timedOut = true; stop() }
    }, 500)
    const code = await new Promise<number | null>((resolve, reject) => { child!.once('error', reject); child!.once('close', resolve) })
    if (killTimer) clearTimeout(killTimer)
    if (cancelled) outcome = { status: 'cancelled', message: 'Stopped on the connected machine.' }
    else if (timedOut) outcome = { status: 'failed', message: 'The approved evaluation time limit was reached. Inspect local logs.' }
    else {
      try {
        const raw = exportRows(directory)
        const expected = readJson<{ n_attempts: number; tasks: unknown[] }>(join(directory, 'harbor.json'))
        const failed = code !== 0 || raw.rows.some(r => r.error) || raw.rows.length !== expected.tasks.length * expected.n_attempts
        const json = JSON.stringify(parseReport(JSON.stringify(raw)))
        outcome = { status: failed ? 'failed' : 'completed', json, ...(failed ? { message: 'Harbor reported an execution error or incomplete trials. Available results were saved; inspect raw logs locally.' } : {}) }
      } catch { /* Preserve generic failure; never upload raw logs, paths or keys. */ }
    }
  } catch { outcome = { status: 'failed', message: 'Harbor could not start. Check the machine’s local logs and approved profile.' } }
  finally {
    if (terminate) { process.removeListener('SIGTERM', terminate); process.removeListener('SIGINT', terminate) }
    if (timer) clearInterval(timer)
    if (monitorTimer) clearInterval(monitorTimer)
    sampleMonitoring(directory)
    if (killTimer) clearTimeout(killTimer)
    closeSync(log)
    // Cancellation and deadlines can leave useful verified trials. Never invent
    // scores for unfinished tasks; export only complete verifier outcomes.
    if (!outcome.json) {
      try {
        const raw = exportRows(directory)
        if (raw.rows.length) outcome.json = JSON.stringify(parseReport(JSON.stringify(raw)))
      } catch { /* Keep the terminal outcome even when no report can be exported. */ }
    }
    try { await cleanupRun(directory) }
    catch { outcome = { ...outcome, status: 'interrupted', message: 'Container cleanup needs attention on this machine. Inspect Docker before starting more work.' }; writeJson(join(directory, 'cleanup-required.json'), true) }
    writeJson(join(directory, 'outcome.json'), outcome)
  }
}
