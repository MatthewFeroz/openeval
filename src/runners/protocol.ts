/** Public descriptions only. Commands, local paths and provider secrets stay on the runner. */
export type RunnerProfile = {
  id: string; digest: string; title: string; benchmark: string; agent: string; model: string
  tasks: number; attempts: number; timeoutSeconds: number; setupCheck: boolean
  taskSet?: string; vendor?: string; maxAttempts?: number; runSettingsVersion?: 1
  /** Names of the MCP servers the worker gives the harness. Absent means none. */
  mcp?: string[]
  /** What those servers offered when the worker last asked. Informational; not part of the digest. */
  mcpTools?: McpTools
}
export type McpTool = { name: string; description: string; params: string[]; required: string[] }
/** `toolCount` is how many tools the server listed; `tools` may hold fewer, or be omitted to save space. */
export type McpServerTools = { name: string; status: 'ok' | 'error' | 'not-probed'; server?: { name: string; version: string }; toolsHash?: string; toolCount?: number; toolsIncomplete?: boolean; tools?: McpTool[]; error?: string }
export type McpTools = { probedAt: string; servers: McpServerTools[] }
export const MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/
export const MAX_MCP_SERVERS = 8
export const MAX_MCP_TOOLS = 100
/** Largest tool list for one profile, as JSON characters. */
export const MAX_MCP_TOOLS_JSON = 48_000
/** All of a worker's tool lists together, in UTF-8 bytes. */
export const MAX_MCP_TOOLS_TOTAL = 200_000
/**
 * A catalog that carries tool lists stays under this many UTF-8 bytes in all,
 * leaving room in Convex's 1 MiB runner document for the rest of the worker.
 * Tool lists are optional, so they are what gives way.
 */
export const MAX_PROFILES_WITH_TOOLS = 600_000
export const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
/** Bytes the optional tool lists add to a catalog, and the catalog's total. */
export function mcpToolsBytes(profiles: { mcpTools?: McpTools }[]) {
  const total = jsonBytes(profiles)
  return { total, tools: total - jsonBytes(profiles.map(p => { const copy = { ...p }; delete copy.mcpTools; return copy })) }
}
const mcpText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && ![...value].some(c => c.charCodeAt(0) < 32)
/** The worker and the backend accept the same tool-list shape and bounds. */
export function validMcpTools(tools: McpTools, names: string[]): boolean {
  if (!tools || typeof tools !== 'object' || !mcpText(tools.probedAt, 64) || !tools.probedAt.trim() || !Array.isArray(tools.servers) || tools.servers.length > MAX_MCP_SERVERS || JSON.stringify(tools).length > MAX_MCP_TOOLS_JSON) return false
  return tools.servers.every(s => !!s && typeof s === 'object' && typeof s.name === 'string' && names.includes(s.name)
    && (s.status === 'ok' || s.status === 'error' || s.status === 'not-probed')
    && (s.server === undefined || (mcpText(s.server.name, 64) && mcpText(s.server.version, 64)))
    && (s.toolsHash === undefined || (typeof s.toolsHash === 'string' && /^[a-f0-9]{12}$/.test(s.toolsHash)))
    && (s.toolCount === undefined || (Number.isSafeInteger(s.toolCount) && s.toolCount >= (s.tools?.length ?? 0) && s.toolCount <= 1_000_000))
    && (s.toolsIncomplete === undefined || typeof s.toolsIncomplete === 'boolean')
    && (s.error === undefined || mcpText(s.error, 160))
    && (s.tools === undefined || (Array.isArray(s.tools) && s.tools.length <= MAX_MCP_TOOLS && s.tools.every(t => !!t && mcpText(t.name, 128) && !!t.name && mcpText(t.description, 300)
      && Array.isArray(t.params) && t.params.length <= 20 && t.params.every(param => mcpText(param, 64) && !!param)
      && Array.isArray(t.required) && t.required.length <= 20 && t.required.every(name => t.params.includes(name))))))
}
/** Readable MCP setup, e.g. `context7, github`, or `No MCP servers`. */
export function mcpLabel(profile: Pick<RunnerProfile, 'mcp'>) {
  return profile.mcp?.length ? profile.mcp.join(', ') : 'No MCP servers'
}
/** Explicit overrides; omitted resources retain each benchmark task's requirements. */
export type RunSettings = { concurrency: number; retries: number; cpus?: number; memoryMb?: number; timeoutSeconds?: number }
export function validateRunSettings(profile: RunnerProfile, settings?: RunSettings): void {
  if (!settings) return
  if (profile.runSettingsVersion !== 1) throw new Error('Update this worker to configure parallel trials and resources.')
  for (const [key, value] of Object.entries(settings)) {
    if (!['concurrency', 'retries', 'cpus', 'memoryMb', 'timeoutSeconds'].includes(key) || !Number.isSafeInteger(value) || value < (key === 'retries' ? 0 : key === 'timeoutSeconds' ? 30 : 1)) throw new Error('Use whole numbers: positive resources and concurrency, nonnegative retries, and a deadline of at least 30 seconds.')
  }
  if (settings.concurrency === undefined || settings.retries === undefined || !Number.isSafeInteger(settings.retries + 1) || (settings.timeoutSeconds !== undefined && !Number.isSafeInteger(settings.timeoutSeconds * 1000))) throw new Error('Invalid run settings.')
  for (const value of [settings.cpus, settings.memoryMb]) if (value !== undefined && !Number.isSafeInteger(value * settings.concurrency)) throw new Error('Combined resource request exceeds numeric precision.')
}
export function executionTimeoutSeconds(profile: RunnerProfile, attempts?: number, settings?: RunSettings) {
  validateRunSettings(profile, settings)
  const fallback = runTimeoutSeconds(profile, attempts)
  return settings?.timeoutSeconds ?? fallback
}
/** Paired, unrevoked workers per account. Each run executes on exactly one of them. */
export const MAX_WORKERS = 3
/**
 * What a worker's host is, for its icon. Detected on the host (not inside the
 * worker container, which would read as a VM) and overridable per worker.
 */
export const MACHINE_KINDS = ['laptop', 'desktop', 'mac-mini', 'mac-studio', 'server', 'cloud', 'linux'] as const
export type MachineKind = typeof MACHINE_KINDS[number]
export const isMachineKind = (value: unknown): value is MachineKind => typeof value === 'string' && (MACHINE_KINDS as readonly string[]).includes(value)
export const RUNNER_ONLINE_MS = 45_000
export const RUNNER_LEASE_MS = 30_000
export const terminalStates = ['completed', 'failed', 'cancelled', 'interrupted'] as const
export type RunStatus = 'queued' | 'running' | 'cancelling' | typeof terminalStates[number]
export function validateProfiles(profiles: RunnerProfile[]) {
  if (new Set(profiles.map(p => p.id)).size !== profiles.length) throw new Error('Use profiles with unique IDs.')
  for (const p of profiles) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(p.id) || !/^[a-f0-9]{64}$/.test(p.digest)) throw new Error('Invalid profile identity.')
    for (const label of [p.title, p.benchmark, p.agent, p.model]) if (!label.trim() || label.length > 160 || [...label].some(c => c.charCodeAt(0) < 32)) throw new Error('Use short profile labels.')
    if (p.taskSet !== undefined && !/^[a-f0-9]{64}$/.test(p.taskSet)) throw new Error('Invalid task set identity.')
    if (p.vendor !== undefined && (!p.vendor.trim() || p.vendor.length > 160 || [...p.vendor].some(c => c.charCodeAt(0) < 32))) throw new Error('Invalid vendor.')
    if (p.mcp !== undefined && (!Array.isArray(p.mcp) || !p.mcp.length || p.mcp.length > MAX_MCP_SERVERS || p.mcp.some(name => typeof name !== 'string' || !MCP_SERVER_NAME.test(name)) || p.mcp.some((name, i) => i > 0 && p.mcp![i - 1] >= name))) throw new Error('Invalid MCP server names.')
    if (p.mcpTools !== undefined && (!p.mcp?.length || !validMcpTools(p.mcpTools, p.mcp))) throw new Error('Invalid MCP tool list.')
    if (p.maxAttempts !== undefined && (!Number.isSafeInteger(p.maxAttempts) || p.maxAttempts < p.attempts || !Number.isSafeInteger(p.maxAttempts * p.tasks))) throw new Error('Invalid approved attempt limit.')
    if (![p.tasks, p.attempts, p.timeoutSeconds].every(Number.isSafeInteger) || p.tasks < 1 || p.attempts < 1 || !Number.isSafeInteger(p.tasks * p.attempts) || p.timeoutSeconds < 30) throw new Error('Profiles require positive safe integer task and attempt counts and a time limit of at least 30 seconds.')
    runTimeoutSeconds(p, p.maxAttempts ?? p.attempts)
  }
  if (profiles.some(p => p.mcpTools !== undefined)) {
    const size = mcpToolsBytes(profiles)
    if (size.tools > MAX_MCP_TOOLS_TOTAL || size.total > MAX_PROFILES_WITH_TOOLS) throw new Error('MCP tool lists are too large for this catalog.')
  }
  return profiles
}

/** timeoutSeconds is the budget for the profile's configured attempts across all tasks. */
export function runTimeoutSeconds(profile: RunnerProfile, attempts = profile.attempts): number {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > (profile.maxAttempts ?? profile.attempts) || !Number.isSafeInteger(attempts * profile.tasks)) throw new Error('Requested attempts exceed this machine’s approval.')
  const seconds = Math.ceil(profile.timeoutSeconds / profile.attempts * attempts)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(seconds * 1000)) throw new Error('Run deadline exceeds safe numeric precision.')
  return seconds
}
