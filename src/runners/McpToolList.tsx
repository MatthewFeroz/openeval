import { useState } from 'react'
import type { McpServerTools, McpTool, RunnerProfile } from './protocol'
import { mcpLabel } from './protocol'
import { HARNESS } from '../harnesses'

type View = 'list' | 'tree'
const VIEW_KEY = 'openeval:mcp-tool-view'

function readView(): View {
  try { return localStorage.getItem(VIEW_KEY) === 'tree' ? 'tree' : 'list' } catch { return 'list' }
}

function formatProbedAt(iso: string) {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return iso
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function serverTitle(entry: McpServerTools) {
  return entry.server?.name && entry.server.name !== 'unknown' ? entry.server.name : entry.name
}

function serverVersion(entry: McpServerTools) {
  return entry.server?.version && entry.server.version !== 'unknown' ? entry.server.version : ''
}

type ServerState =
  | { kind: 'missing' | 'not-probed' | 'error'; name: string; label: string; note: string }
  | { kind: 'ok'; name: string; title: string; version: string; tools: McpTool[]; total: number; more: boolean; countLabel: string; hash?: string; note?: string }

/** One description of a server's probe result, shared by the list and tree views. */
function serverState(name: string, entry?: McpServerTools): ServerState {
  if (!entry) return { kind: 'missing', name, label: 'not probed', note: 'Tool list not recorded for this server yet.' }
  if (entry.status === 'not-probed') return { kind: 'not-probed', name: entry.name, label: 'stdio · not probed', note: entry.error || 'stdio servers start inside the task container.' }
  if (entry.status === 'error') return { kind: 'error', name: entry.name, label: 'probe failed', note: `Could not list tools: ${entry.error || 'unreachable'}. The evaluation can still run if the task container can reach it.` }
  const tools = entry.tools ?? []
  // The worker may shorten or omit details to keep its updates small; the count is still the server's.
  const total = entry.toolCount ?? tools.length
  const more = !!entry.toolsIncomplete
  const countLabel = `${total}${more ? '+' : ''} ${total === 1 && !more ? 'tool' : 'tools'}`
  const note = total === 0 && !more ? 'This server reported no tools.'
    : tools.length < total || more
      ? `${!tools.length ? 'Tool details were left out to keep the worker update small.' : `Showing ${tools.length} of ${total}${more ? '+' : ''} tools.`}${more ? ' The server lists more tools than the worker reads.' : ' The full list is on the worker.'}`
      : undefined
  return { kind: 'ok', name: entry.name, title: serverTitle(entry), version: serverVersion(entry), tools, total, more, countLabel, hash: entry.toolsHash, note }
}

function Params({ tool }: { tool: McpTool }) {
  if (!tool.params.length) return null
  return <span className="mcp-params" aria-label={`Arguments: ${tool.params.map(param => tool.required.includes(param) ? param : `${param} (optional)`).join(', ')}`}>
    {tool.params.map(param => {
      const required = tool.required.includes(param)
      return <span key={param} className={required ? 'mcp-param' : 'mcp-param mcp-param-optional'} aria-hidden="true">{required ? param : `${param}?`}</span>
    })}
  </span>
}

function Monogram({ text, kind }: { text: string; kind: ServerState['kind'] }) {
  return <span className={`mcp-mono mcp-mono-${kind}`} aria-hidden="true">{(text.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()}</span>
}

function ServerCard({ state }: { state: ServerState }) {
  if (state.kind !== 'ok') {
    return <div className={`mcp-server mcp-server-${state.kind}`}>
      <div className="mcp-server-head">
        <Monogram text={state.name} kind={state.kind} />
        <div className="mcp-server-title"><strong>{state.name}</strong></div>
        <span className="mcp-chip">{state.label}</span>
      </div>
      <p className={state.kind === 'error' ? 'mcp-server-note mcp-server-error' : 'mcp-server-note'}>{state.note}</p>
    </div>
  }
  return <div className="mcp-server">
    <div className="mcp-server-head">
      <Monogram text={state.title} kind="ok" />
      <div className="mcp-server-title">
        <strong>{state.title}{state.version && <span className="mcp-version"> {state.version}</span>}</strong>
        <span className="mcp-server-meta">{state.name}{state.hash ? ` · #${state.hash}` : ''}</span>
      </div>
      <span className="mcp-chip mcp-chip-count">{state.countLabel}</span>
    </div>
    {state.tools.length > 0 && <ul className="mcp-tools">
      {state.tools.map((tool, index) => <li className="mcp-tool" key={`${tool.name}:${index}`}>
        <div className="mcp-tool-line"><code>{tool.name}</code><Params tool={tool} /></div>
        {tool.description && <p>{tool.description}</p>}
      </li>)}
    </ul>}
    {state.note && <p className="mcp-server-note">{state.note}</p>}
  </div>
}

function ServerBranch({ state }: { state: ServerState }) {
  if (state.kind !== 'ok') {
    return <li className={`mcp-node mcp-node-${state.kind}`}>
      <div className="mcp-node-row"><span className={`mcp-dot mcp-dot-${state.kind}`} aria-hidden="true" /><strong>{state.name}</strong><span className="mcp-chip">{state.label}</span></div>
      <p className={state.kind === 'error' ? 'mcp-node-note mcp-server-error' : 'mcp-node-note'}>{state.note}</p>
    </li>
  }
  return <li className="mcp-node">
    <details open>
      <summary className="mcp-node-row">
        <span className="mcp-dot mcp-dot-ok" aria-hidden="true" />
        <strong>{state.title}{state.version && <span className="mcp-version"> {state.version}</span>}</strong>
        <span className="mcp-chip mcp-chip-count">{state.countLabel}</span>
      </summary>
      {(state.tools.length > 0 || state.note) && <ul className="mcp-tree">
        {state.tools.map((tool, index) => <li className="mcp-node mcp-leaf" key={`${tool.name}:${index}`}>
          <div className="mcp-node-row"><code title={tool.description || undefined}>{tool.name}</code><Params tool={tool} /></div>
          {tool.description && <p className="mcp-node-note mcp-node-desc" title={tool.description}>{tool.description}</p>}
        </li>)}
        {state.note && <li className="mcp-node mcp-leaf"><p className="mcp-node-note">{state.note}</p></li>}
      </ul>}
    </details>
  </li>
}

/** Side-by-side preview of the MCP tools each selected setup exposes to the agent, as cards or as a tree. */
export function McpToolList({ profiles, workerName }: { profiles: (RunnerProfile | undefined)[]; workerName?: string }) {
  const [view, setView] = useState<View>(readView)
  const choose = (next: View) => {
    setView(next)
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* the choice just won't be remembered */ }
  }
  const probedTimes = profiles.map(p => p?.mcpTools?.probedAt).filter((t): t is string => !!t).sort()
  const latestProbed = probedTimes.at(-1)
  const subtitle = latestProbed
    ? `Probed on ${workerName ?? 'worker'} · ${formatProbedAt(latestProbed)}`
    : profiles.some(p => p?.mcp?.length) ? 'Tool list not recorded yet' : undefined

  return <section className={`mcp-map mcp-map-${view}`} aria-label="MCP tools the agent will see">
    <div className="mcp-map-head">
      <div className="mcp-map-title">
        <h4>MCP tools the agent will see</h4>
        {subtitle && <small>{subtitle}</small>}
      </div>
      <div className="mcp-view-toggle" role="group" aria-label="Tool list layout">
        {(['list', 'tree'] as const).map(option => <button key={option} type="button" aria-pressed={view === option} onClick={() => choose(option)}>
          {option === 'list' ? <ListIcon /> : <TreeIcon />}{option === 'list' ? 'List' : 'Tree'}
        </button>)}
      </div>
    </div>
    <div className="mcp-cols">
      {profiles.map((profile, index) => {
        const heading = `${index === 0 ? 'First setup' : 'Second setup'}${profile ? ` · ${mcpLabel(profile)}` : ''}`
        const harness = profile ? HARNESS[profile.agent]?.name ?? profile.agent : ''
        let body
        if (!profile) body = <p className="mcp-empty">Choose a configured MCP setup to inspect its tools.</p>
        else if (!profile.mcp?.length) body = <p className="mcp-empty">No MCP servers. {harness} uses only its built-in tools.</p>
        else if (!profile.mcpTools) body = <p className="mcp-empty">Tool list not recorded yet. Restart your worker or run <code>openeval runner setup --mcp</code> to probe {profile.mcp.join(', ')}.</p>
        else {
          const byName = new Map(profile.mcpTools.servers.map(server => [server.name, server]))
          const states = profile.mcp.map(serverName => serverState(serverName, byName.get(serverName)))
          const toolTotal = states.reduce((sum, state) => sum + (state.kind === 'ok' ? state.total : 0), 0)
          const anyMore = states.some(state => state.kind === 'ok' && state.more)
          body = view === 'list'
            ? <div className="mcp-servers">{states.map(state => <ServerCard key={state.name} state={state} />)}</div>
            : <div className="mcp-tree-root">
              <div className="mcp-node-row mcp-root-row"><span className="mcp-root-mark" aria-hidden="true" /><strong>{harness}</strong><span className="mcp-chip">{states.length} MCP {states.length === 1 ? 'server' : 'servers'}</span>{states.some(state => state.kind === 'ok') && <span className="mcp-chip mcp-chip-count">{toolTotal}{anyMore ? '+' : ''} {toolTotal === 1 && !anyMore ? 'tool' : 'tools'}</span>}</div>
              <ul className="mcp-tree" aria-label={`${heading} tool tree`}>{states.map(state => <ServerBranch key={state.name} state={state} />)}</ul>
            </div>
        }
        return <div className="mcp-col" key={profile ? `${profile.id}:${index}` : index}>
          <h5>{heading}</h5>
          {body}
        </div>
      })}
    </div>
  </section>
}

function ListIcon() {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="2" y="2.5" width="12" height="4" rx="1" /><rect x="2" y="9.5" width="12" height="4" rx="1" /></svg>
}

function TreeIcon() {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="4" cy="3.5" r="1.5" /><circle cx="11" cy="8" r="1.5" /><circle cx="11" cy="12.5" r="1.5" /><path d="M4 5v7.5h5.5M4 8h5.5" /></svg>
}
