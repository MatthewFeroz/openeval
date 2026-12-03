# Run Harbor from the browser on connected machines

The CLI includes [one-command setup](setup-command.md) for a persistent Linux
worker, account pairing, and a local masked provider-key form. The manual
commands below remain available for workers you prepare yourself.

OpenEval CLI 0.3.0 is published as `@mattferoz/openeval` and includes setup and the
connected runner. It replaces the earlier `@mattferoz/heval` package; the `heval`
command still works as an alias for `openeval`. The website and Convex backend must deploy compatible connected-runner code; installing the CLI does not update the hosted application.

```text
Browser on laptop / another browser session
                 │ Clerk sign-in
                 ▼
      Hosted OpenEval + Convex workspace
       machines · queue · results
                 ▲
                 │ outbound HTTPS; no inbound ports
          ┌──────┴──────┐
     Linux PC        Cloud Linux VM
     OpenEval runner    OpenEval runner
       Harbor          Harbor
       Docker          Docker
```

Your browser doesn't need to stay open. Each machine runs a small polling daemon; a separate local supervisor owns each Harbor execution. Closing/restarting the polling daemon does not terminate that supervisor. The daemon reconnects to the same run; repeated delivery attempts save one result. A machine reboot interrupts execution; a run is never automatically repeated on another machine.

The current source pin is Harbor 0.27.0. It is covered by the required
connected-evaluation CI job, which runs the setup profile through a live daemon,
Harbor and Docker and verifies the resulting combined report. Older archived
manual smoke evidence may still record the Harbor version used when it was
captured.

The runner accepts only the exact Harbor version its CLI was built with. The
published CLI 0.4.0 and a CLI built from this revision require Harbor 0.27.0;
the published CLI 0.3.0 and 0.3.1 require 0.24.0. Upgrade Harbor and the CLI together. The earlier
`@mattferoz/heval@0.2.0` requires Harbor 0.23.0.

## Upgrading an existing worker to Harbor 0.27.0

Finish or cancel active evaluations before replacing the worker runtime. Install
a CLI built from this revision, then rerun `openeval setup` for a managed
worker. Setup refuses to replace a container built from a different artifact;
stop and remove only the container, preserving the worker's persistent volume,
then rerun setup with the same name. See [worker upgrades](setup-command.md).
For a manually prepared Linux worker, install the exact supported version with
`uv tool install --upgrade 'harbor==0.27.0'`, then check `openeval doctor` before
restarting the daemon.

Harbor 0.25 through 0.27 change how some runs are graded and retried:

- The verifier now also runs after provider errors such as rate limits or
  server errors. Harbor marks those rewards invalid (`reward_valid: false`), and
  OpenEval scores them as 0, as Harbor 0.24 did by skipping verification.
  Connected runs still leave every trial that ended in an error out of the
  saved report.
- With retries enabled, Harbor no longer retries a nonzero agent exit, a
  context-window overflow or a rejected request, and now retries provider
  usage-limit errors.
- Claude Code drops the vendor prefix from model IDs such as `zai/glm-5.3`
  and, for non-Anthropic vendors, sends the key as a bearer token. OpenEval's
  Merge profiles set `skip_model_parsing: true` so Merge still receives the
  full model ID and the same API key header as under 0.24. Add it to your own
  Harbor run templates that route Claude Code through a gateway.
- Grok Build's server-side web search now follows the task's network policy
  and is on for tasks with public network access. Harbor 0.24 always turned it
  off. OpenEval's Merge profiles keep it off with `disable_web_search: true`.
- Remote MCP servers can send HTTP headers whose values reference worker
  environment variables, such as `Authorization: Bearer ${TOKEN}`. Claude Code
  and Codex support them.
- The default skills directory inside task containers moved from
  `/harbor/skills` to `/runtime/skills`.

See the upstream release notes for
[0.25.0](https://github.com/harbor-framework/harbor/releases/tag/v0.25.0),
[0.26.0](https://github.com/harbor-framework/harbor/releases/tag/v0.26.0) and
[0.27.0](https://github.com/harbor-framework/harbor/releases/tag/v0.27.0).

Since 0.24.0, Harbor validates built-in agent options at preflight. Review custom kwargs
with `harbor agent schema AGENT`. It also uses each harness's own reasoning
default when effort is omitted. Set `reasoning_effort` or `thinking` explicitly
when comparing runs that require a fixed effort. Pi now preserves requested
thinking on custom endpoints and exports ATIF trajectories. Separate verifier
images take precedence over agent images, and multi-step verifier files no
longer leak into the next agent phase. See the
[upstream release notes](https://github.com/harbor-framework/harbor/releases/tag/v0.24.0).

Keep historical artifacts unchanged. Record the Harbor version and the resolved
agent options with new evaluation snapshots; runs made under different runtime
versions or reasoning settings are different treatments.

New to this setup? Follow [Your first OpenEval evaluation](first-evaluation.md)
for a command-by-command walkthrough from a fresh Ubuntu worker to a saved result.

## 1. Install the preview on Linux

Use a dedicated Linux machine or VM you control, with Node.js 22+, Docker Engine and Compose available to your account, Python 3.12+, and Harbor **0.27.0**. The machine must have outbound HTTPS access to your Convex deployment and any image/model providers used by its tasks. The browser never receives access to the Docker socket.

Docker access grants substantial control of the host. This is a personal/trusted-worker architecture, not a public sandbox for untrusted users. Approve task files and agent configuration on the worker itself. Start with one task and one attempt.

The published CLI 0.4.0 uses Harbor 0.27.0. Its installation command is:

```sh
npm install -g @mattferoz/openeval@0.4.0
openeval --version
openeval --help
```

Expect version `0.4.0` and `setup`, `runner connect`, `runner start`, and
`runner setup` in the help output. Bun and a repository checkout are not required for the npm
installation. Use the same command to upgrade an older installation, after
active evaluations finish.

If this machine has the earlier `@mattferoz/heval` package installed globally,
run `npm uninstall -g @mattferoz/heval` first. Both packages provide the `heval`
command, so npm refuses to install one over the other.

To build the CLI from source instead (Bun is needed only for this build):

```sh
git clone --branch main https://github.com/MatthewFeroz/openeval.git
cd openeval
bun install --frozen-lockfile
bun run cli:pack
npm install -g ./.scratch/mattferoz-openeval-0.4.0.tgz
openeval --help
```

Alternatively, copy the built tarball to each machine and install it with `npm install -g /path/to/package.tgz`. No Bun dependency is required on those machines. Don't install a tarball over a different CLI version while a run is active.

With `uv` installed, install the Harbor version your CLI requires. The published
0.4.0 and a CLI built from this revision need 0.27.0; the published 0.3.1 needs 0.24.0:

```sh
uv tool install 'harbor==0.27.0'
harbor --version
docker info
docker compose version
```

The connected runner expects Harbor and its Docker engine on the same Linux machine. Use a separate runner on a remote VM; do not expose a public Docker TCP socket. [Docker's installation guide](https://docs.docker.com/engine/install/) and [Harbor installation](https://docs.harborframework.com/getting-started/installation) cover prerequisite setup.

## 2. Connect your computer

Runner setup presents four steps: **Set up your machine**, **Connect your
computer**, **Connect your model provider**, and **Run your first evaluation**.
With the setup-enabled CLI, `openeval setup` prepares the worker and opens a local
page. Choose **Connect to OpenEval**, sign in, name the computer, and authorize it.
The browser returns to local setup to connect the provider. API keys stay local.

For an existing Linux worker, open Runner setup, choose **Setup is open**, then
**Use a pairing code instead**. Create a code and use the displayed deployment
URL with `openeval runner connect --url https://YOUR-DEPLOYMENT.convex.cloud`.
Paste the one-time code when prompted. It expires after ten minutes. Start the
worker with `openeval runner start` (or `--harbor /absolute/path/to/harbor`).

After connecting a model, **Run my first evaluation** checks Docker with the
free Oracle reference task, then starts the model task only if that check
passes. This model task uses provider credits. Results and run history live on
Library; Settings manages computers and connections.

The daemon stores its credential, profiles, and runs under `~/.heval/runner` by default. Files containing connection state are written with mode `0600` inside a `0700` directory. Convex stores a digest of the credential. Use `--state /absolute/path` consistently when choosing another location. Pair each machine independently; do not copy `connection.json` to another host.

## 3. Approve a model-backed evaluation

The **Connect your model provider** step on Runner setup links to a worker-local
provider page. With an updated source-built CLI, run `openeval provider setup merge`
on the worker. The page provides a masked key field, catalog validation, and
model/harness selection for creating connection-smoke profiles. No model calls
are made. Existing profiles are never overwritten. The hosted page accepts only
the local setup link, not the API key; neither that link nor the key is uploaded
to Convex. Use the same `--state` as the runner. See the
[browser setup instructions](first-evaluation.md#11-save-the-provider-connection-on-the-worker)
for WSL and SSH forwarding. Older npm builds retain the terminal flow below.

For Merge Gateway, the CLI can now create the connection and profiles for you:

```sh
openeval provider connect merge
openeval provider status merge
openeval runner setup --model YOUR_MODEL_ID --harnesses codex,claude-code,opencode,pi
openeval runner test --profile merge-codex
```

The hidden key prompt validates the catalog; setup makes no model calls. The
last command runs a real model-backed smoke test locally and uses credits.
No pairing is needed for local testing. Once paired, these same profiles are
available under New comparison in Library. Use the same `--state`
directory throughout.
See [the CLI connection guide](../packages/cli/README.md#one-merge-gateway-key-for-openeval-evaluations)
for replacement, removal, per-harness tests, and storage details. Merge profiles
use `"provider": "merge"` instead of `envFile`; mixing the two is rejected.

The browser can select only profiles advertised by its paired machine. It cannot supply shell commands, file paths, arbitrary Docker settings, or model keys. This release supports **explicit local Harbor task directories**, one agent/model per profile, configurable parallel trials and optional retries on execution errors (not failed verification scores). Task counts, trial counts, profiles per worker, and harness/model combinations have no fixed product caps. Counts and their totals must remain safe positive integers; each worker still explicitly approves the maximum attempts. Download/prepare benchmark tasks on the machine first. Unverified catalog versions, registry globs, multi-agent sweeps, and automatic cloud provisioning aren't offered as runnable choices.

### Catalog benchmarks

The custom comparison flow lists task sets installed on the selected worker, using
`src/runners/benchmarks.ts` to identify pinned benchmarks by content hash. Add
benchmarks from the worker terminal. For example, the five-task OpenThoughts-TBLite smoke set:

```sh
git clone https://github.com/open-thoughts/OpenThoughts-TBLite ~/.heval/benchmarks/openthoughts-tblite
git -C ~/.heval/benchmarks/openthoughts-tblite checkout 5c37b41f00ce04719a4453061076ae9f46b74b7d
openeval runner setup --benchmark tblite-smoke --source ~/.heval/benchmarks/openthoughts-tblite \
  --model YOUR_MODEL_ID --harnesses codex,claude-code,pi
```

Setup refuses tasks whose content differs from the pin. It copies them into the
runner state and creates one profile per harness and model. Run it again with
another `--model` to offer more models. Use `--benchmark tblite` with the same
source checkout to install the full 100-task set. Both TBLite entries are preview
benchmarks: their pinned content is installable, but a full OpenEval evaluation has
not yet validated them.

### MCP setups

**Compare MCP setups** runs one harness and model on the same tasks with two
different sets of MCP servers, for example none against Context7. Define the
servers on the worker in a JSON file, in Harbor's MCP server format:

```json
{ "servers": [
  { "name": "context7", "transport": "streamable-http", "url": "https://mcp.context7.com/mcp" },
  { "name": "github", "transport": "streamable-http", "url": "https://api.githubcopilot.com/mcp/",
    "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" } }
] }
```

Then run setup once without `--mcp` for the baseline and once with it:

```sh
openeval runner setup --benchmark tblite-smoke --source ~/.heval/benchmarks/openthoughts-tblite \
  --model YOUR_MODEL_ID --harnesses claude-code
openeval runner setup --benchmark tblite-smoke --source ~/.heval/benchmarks/openthoughts-tblite \
  --model YOUR_MODEL_ID --harnesses claude-code --mcp ~/mcp/servers.json --mcp-env ~/mcp/tokens.env
```

Each setup becomes its own approved profile. OpenEval shows the server names
and, before a comparison starts, a preview of each remote server's tools: names,
the first line of each description and parameter names, filtered as described
below. URLs, commands and tokens stay on the worker. Write credentials in
headers as `${NAME}` and put their values in the `--mcp-env` file (`NAME=value`
lines). The runner passes Harbor only the variables those headers reference,
when a run starts. Setup refuses literal credentials in `Authorization`, key,
token, secret, session or cookie headers: write the whole value as `${NAME}` or
`Bearer ${NAME}`. It also refuses credentials or token-shaped values in a URL
query string, server names containing `__`, and
variable names the worker or a model provider already uses, such as
`OPENAI_API_KEY` or `PATH`; prefer names like `MCP_GITHUB_TOKEN`. Run setup
again with another `--mcp-env` file to rotate the tokens; the approval stays the
same.

- `stdio` servers run their `command` inside the task container, so the task
  image must provide it (for example `npx` needs Node.js).
- Remote servers need network access from the task container.
- Claude Code and Codex support headers. OpenCode, Pi, Terminus 2 and Grok Build
  support MCP servers without headers. Deep Agents does not support MCP.
- When a run starts, the worker connects to each remote MCP server and records
  what it reports: its own name and version, its tool names, and a hash of the
  tool definitions (names, descriptions and input schemas) the agent sees, for
  example `context7: Context7 4.7.3, 2 tools #efa09f9ae72e`. Hosted servers can
  change between runs; a different version or hash means a different
  treatment. `stdio` servers start inside the task container and are not probed.
  Everything a server reports is filtered before it is saved: links, email
  addresses, the configured header values and token-like strings are removed,
  and a failed probe records a short local reason (such as `HTTP 401 for
  initialize` or `timed out`), never the server's own message. The run's time
  limit includes the probe, and a cancellation during it stops the run before
  Harbor starts. Results label a setup with more than 100 characters of server
  names as a count and short hash, such as `4 MCP servers #1a2b3c4d`. A legacy SSE
  server may only direct requests to its own origin.
- The tool preview is probed at `runner setup --mcp` and again whenever the
  worker starts, and cached in `mcp-tools/` beside `profiles.json`. It is
  informational and not part of the approval. Large lists are shortened to fit
  the worker's updates; the builder then says how many tools it is showing.
- Each trial records how many calls the agent made to the configured MCP
  servers, from Claude Code's and Codex's logs. Calls to servers a task provides
  itself are not counted. Other harnesses show the count as not recorded. A setup that
  made no calls was available but unused.
- Harness and model comparisons use only profiles without MCP servers, so MCP
  can't confound them. Results label each stack with its servers, such as
  `claude-code / claude-sonnet-5 + context7`.

### Run deadlines

`timeoutSeconds` is the deadline budget for all tasks at the profile's configured
`n_attempts`. Custom profiles explicitly set this budget to cover their task set.
The browser and worker scale it by `requestedAttempts / n_attempts` (rounded up
to whole seconds). `maxAttempts` remains an explicit worker approval. There is
no two-hour ceiling; unsafe numeric values are rejected.

For catalog TBLite profiles, the base budget sums each task's agent, verifier and
build timeouts (600 seconds for an omitted build timeout), plus 1,800 seconds per
task for harness setup, environment restart, cleanup and orchestration. The full
set receives 611,080 seconds (about 170 hours) per attempt; the five-task smoke
set receives 21,000 seconds. These are conservative deadlines, not runtime
estimates or spending caps. Regenerate the checked-in hashes and budgets with
`bun scripts/pin-tblite.ts /path/to/pinned/OpenThoughts-TBLite`.

Upgrade the worker CLI along with the backend and frontend to use scaled
deadlines. Existing profile budgets stay as approved; re-create existing catalog
profiles or explicitly edit their budgets to adopt the new catalog defaults.

Add an entry to `~/.heval/runner/profiles.json` while retaining the setup profile:

```json
{
  "schemaVersion": 1,
  "profiles": [
    {
      "id": "heval-setup",
      "title": "Check this machine",
      "benchmark": "OpenEval setup check v1",
      "config": "setup.json",
      "timeoutSeconds": 300
    },
    {
      "id": "my-one-task-eval",
      "title": "My one-task evaluation",
      "benchmark": "My reviewed benchmark snapshot",
      "config": "one-task.json",
      "envFile": "/home/heval-worker/.config/heval/model.env",
      "timeoutSeconds": 600
    }
  ]
}
```

Create `one-task.json` alongside it, replacing the example model and task path with the combination you have verified:

```json
{
  "n_attempts": 1,
  "agents": [{ "name": "terminus-2", "model_name": "openai/YOUR-MODEL" }],
  "tasks": [{ "path": "/home/heval-worker/tasks/my-reviewed-task" }]
}
```

For manually configured providers, put the variables required by the Harbor agent in the local `envFile`, e.g. `OPENAI_API_KEY=...`, with restricted permissions. Never commit them. The supervisor deliberately does not inherit arbitrary credentials from the daemon's environment. Agent `kwargs`, `env`, and explicit setup/execution timeout overrides are accepted from manually configured JSON. Merge profiles generate routing and harness settings automatically and reject manual `kwargs`/`env` overrides. Supported built-in agents are Oracle, Codex, Claude Code, OpenCode, Pi, and Terminus 2; only the Oracle/Docker route has been exercised without paid credentials in the automated cloud smoke test. Model-backed combinations need your own compatibility/model-access check.

Task contents, executable configuration, and versioned execution metadata
contribute to the profile digest. Execution metadata records relative file and
directory names, entry kinds, and executable permission bits, including empty
directories. Each claimed run gets a copied task snapshot; its contents and
execution metadata must both match the approved profile before Harbor starts.
A changed task cannot silently execute under an older browser selection.
Identical configuration, contents, and execution metadata on two machines give
the same digest despite different absolute task paths.

Benchmark `taskSet` identifiers and checked-in task pins still identify file
names and bytes only. They do not pin executable permissions or empty
directories. The additional approval check preserves those existing content
pins; a catalog that pins execution metadata would require a separate migration.
Base image tags and provider model aliases may still change upstream; pin those
yourself for published comparisons. Harness installation dependencies are not
automatically frozen by OpenEval.

Upgrade workers when idle. The daemon automatically advertises the new approval
digests without rewriting local profiles. Queued work selected under an older
digest fails visibly as an approved-profile change; review the selection and
start again. Already claimed runs retain their copied tasks and recovery state.
Moving queued work requires both workers to advertise the same digest, so
upgrade both before transferring work. This change needs no backend schema or
benchmark-pin update.

Model calls use the credentials on the selected machine. Its owner pays for model usage and VM resources. Time/trial limits are **not** dollar spending caps. The default setup check uses no model credits; a cloud VM may still incur compute charges.

## 4. Keep the machine connected

Copy [the user-service example](../deploy/openeval-runner.service.example) to `~/.config/systemd/user/openeval-runner.service`, and replace its paths with `command -v openeval`, `command -v harbor`, and your home/state directories. Then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now openeval-runner
systemctl --user status openeval-runner
journalctl --user -u openeval-runner -f
```

Enable lingering for that dedicated account if the service must stay available after logout (`loginctl enable-linger USER`, with the privileges your distro requires). `KillMode=process` deliberately lets detached supervisors survive daemon restarts. Cancel active evaluations in the UI before intentionally shutting down the machine. Restart the daemon with the same state directory; keep the state disk persistent when replacing a VM.

The runner checks health every minute and polls every five seconds. Plan Convex usage accordingly; this is a small personal-worker implementation, not a fleet-scale event dispatcher.

## Sessions, moves, and failures

- **Another browser/device:** sign into the same OpenEval account. Machine state, queued/running jobs, and saved reports come from Convex. Team report invitations do not grant machine-execution access.
- **Move queued work:** choose a destination on that evaluation's card. It must be connected and advertise the exact profile digest. Once a machine claims the run it cannot move.
- **Daemon crash or network interruption:** the independent supervisor continues on that machine. The outcome is kept locally until reconnection. A new daemon session may wait up to 30 seconds for the previous connection lease to expire. Claims and report uploads are idempotent. Preserve the original state directory and pairing; re-pairing or deleting state is not a recovery step.
- **Host reboot, supervisor crash, or missing state:** OpenEval marks the run interrupted and does not rerun it. A cleanup marker blocks further execution on that runner. Inspect local logs, then use `openeval runner cleanup RUN_ID --state STATE_DIRECTORY` to stop any matching orphaned Harbor process and remove only Compose resources belonging to that recorded run. Removing the marker by hand can hide orphaned work; use the command after investigation.
- **Cancel:** queued work cancels immediately. Running work shows cancellation pending until the machine acknowledges stopping and cleanup. An offline machine cannot be stopped instantaneously by the web client. With the updated source-built worker and backend, cleanup failures stay interrupted and the local cleanup marker blocks new execution. Available finished verifier outcomes are saved as a partial report; unfinished tasks are not scored.
- **Switch off:** the switch in Runner setup stops a worker from claiming new runs; its current run finishes and queued work waits. Starting, enqueuing, or moving work onto it is refused until it is switched back on.
- **Machine icon:** the worker reports its host kind (laptop, desktop, Mac mini, Mac Studio, server, cloud VM, or Linux/WSL). `openeval setup` detects it on the host because a container only sees Docker's VM; manual container recipes set `HEVAL_MACHINE_KIND`. Override it from the row's menu. See [`machine.ts`](../packages/cli/src/runner/machine.ts).
- **Disconnect:** the credential is revoked and queued work is cancelled. A connected daemon asks its current supervisor to stop; for an offline machine, inspect/stop its physical processes yourself. Reports remain saved.
- **Local evidence:** `openeval runner status` shows run IDs without credentials. Raw Harbor logs are under `STATE/runs/RUN_ID/jobs/evaluation`, with supervisor output in the parent directory. OpenEval uploads only normalized/sanitized trial results, not raw logs or configuration. Treat raw local output as potentially sensitive.
- **Storage full:** successful local results stay on disk if the server rejects their upload. Do not delete the state directory to force a retry; recover the export locally with `openeval open STATE/runs/RUN_ID/jobs/evaluation`.

Preview limits: 3 connected workers per owner (disconnect one to pair another), 200 evaluation records and the existing 100 saved-report limit. Reports retain a 750 KB document limit; there is no separate trial-row cap. If a combined report exceeds that size, individual run reports and completion state remain available. Live container migration, automatic retries/failover, VM provisioning, organization-wide worker sharing, and dollar budgets are follow-up work.

## Validation and deployment

`bun run test:backend` includes queue/ownership/claim tests. `bun run cli:test`
covers profile hashing, immutable copies, URL validation, private state, and
compatibility with Harbor's default-elided configs. CI also runs
`bun run test:evaluations:e2e`: it starts an isolated local Convex backend, a
separate live daemon process, Harbor and Docker; completes the bundled Oracle
task without model calls; and requires both the child report and combined
experiment report. It also restarts its own daemon during execution, rejects
telemetry while retaining heartbeats/report delivery, cancels queued work without
launching it, and checks active cancellation through offline recovery and Docker
cleanup.
Build the CLI before the broader manual cloud smoke:

```sh
bun run cli:build
HEVAL_SMOKE_ENV=/path/to/preview-key.env \
HEVAL_SMOKE_URL=https://YOUR-PREVIEW.convex.cloud \
HEVAL_SMOKE_HARBOR=/absolute/path/to/harbor \
  bun scripts/runner-smoke.ts
```

Use an isolated preview exactly as in [the report smoke instructions](hosted-reports.md#reproduce-the-smoke-test). The test installs its own short-lived JWT issuer there, uses real Convex functions and real Harbor/Docker execution, and must never target production. It exercises two separate runner state directories/processes on **one physical Linux host**; network reachability and firewall behavior on two actual physical machines remain a deployment check. Browser videos, screenshots and JSON evidence go to `recordings/connected-runner-flow/`. Revoke the temporary deploy key afterward.

The canonical frontend routes are `/settings` and `/library?new=1`. Existing `/machines` and `/evaluations` links remain supported. Deployment uses the same Vercel + Convex + Clerk configuration as saved reports. Merge/deploy matching frontend/backend revisions together. No paid cloud resources are provisioned by connecting a runner.


## Configuring execution in a comparison

Updated workers advertise support for execution settings. In Library, choose New comparison and Custom experiment, then select
installed harness/model profiles, then open **Advanced settings**. You can set
parallel trials within each run, retries per trial error, CPU cores and RAM
(MiB) per trial, and a deadline in minutes for the whole harness/model run.
Attempts remain within the profile's locally approved `maxAttempts`.

The default remains one parallel trial and zero retries. Blank resource fields
preserve each task's requirements, and a blank deadline uses the profile's
attempt-scaled deadline. Resource overrides change benchmark conditions; the
review and saved run show them. Requested parallelism is a ceiling: a job with
one trial cannot occupy two slots. Different harness/model runs still execute
sequentially on one connected worker.

Choose concurrency using the Docker engine or VM allocation, leaving headroom
for its worker and other workloads. For example, two 4096-MiB task containers
request 8192 MiB plus overhead; the worker container's own memory limit does not
limit its sibling task containers. OpenEval does not automatically resize Docker
or reserve capacity. Provider rate limits also affect useful concurrency.
Retries can increase spending; neither the deadline nor concurrency is a dollar
cap. These controls do not impose a total task/trial count limit.

The browser request, backend queue, and isolated `harbor.json` snapshot retain
these settings. Backend and worker validation reject invalid settings and
requests targeting older workers, rather than silently running sequentially.
Deploy the updated Convex schema/functions first, then the frontend, and upgrade
the worker when idle. Older workers continue to use the existing default flow.
The new CLI's capability field requires the updated backend schema; installing
it alone does not update the hosted application. No deployment is performed by
building or testing this feature.

### Model prices

The eleven-model picker displays public Merge documentation prices without an API
key. Each rate card links to its source and shows when it was checked, including
published promotion, peak-hour, and long-context conditions. Refresh this snapshot
with `bun run models:refresh`; the importer fails rather than guessing if the
public table changes. Context limits retain the docs' rounded precision.

A newer catalog from the connected worker takes precedence for that model. Its
key stays local. Account availability comes from approved worker profiles, so a
published price does not enable a model or provider for execution. Explicit vendor
selections display that vendor's rate; automatic routing shows a labeled starting
rate. Provider token prices exclude Merge fees.

OpenRouter is a visual reference only; all rates come from Merge.
