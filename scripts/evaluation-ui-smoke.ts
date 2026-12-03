/** Real wizard/components, simulated auth and Convex transport. No model calls. */
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import catalog from '../src/runners/merge-public-catalog.json'
import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'
import reportFixture from '../results/harbor/demo-evaluation.json'
import { initialReportProject } from '../src/reports/project'
import type { ReportData } from '../src/reports/format'
const capture=process.argv.includes('--capture')?process.argv[process.argv.indexOf('--capture')+1]:''
if(process.argv.includes('--capture')&&!capture)throw Error('Usage: --capture <directory>')
if(capture)await mkdir(capture,{recursive:true})
const profiles=['codex','claude-code','pi'].map((agent,i)=>({id:agent,digest:String(i+1).repeat(64),title:agent,benchmark:'OpenEval connection smoke',agent,model:'deepseek/deepseek-v4.1-flash',vendor:'particle',taskSet:'027851e8453b8dbda1df2aa930e41fd297bbc5f8b01e41387ba7bdc16603d38d',runSettingsVersion:1,maxAttempts:3,tasks:1,attempts:1,timeoutSeconds:600000,setupCheck:false}))
profiles.push({...profiles[0],id:'other-model',model:'zai/glm-5.3',vendor:'zai'})
profiles.push({...profiles[0],id:'codex-baseten',vendor:'baseten'})
const configuredModel='acme/worker-approved-model'
profiles.push({...profiles[0],id:'codex-custom-primary',model:configuredModel,vendor:'worker-primary'})
profiles.push({...profiles[0],id:'codex-custom-secondary',model:configuredModel,vendor:'worker-secondary'})
profiles.push({...profiles[1],id:'claude-custom-primary',model:configuredModel,vendor:'worker-primary'})
profiles.push({...profiles[0],id:'codex-inherited-name',model:'constructor',vendor:'worker-primary'})
profiles.push({
  ...profiles[1], id: 'claude-context7', digest: 'a'.repeat(64), mcp: ['context7', 'local-files'],
  mcpTools: {
    probedAt: '2026-11-25T19:02:00.000Z',
    servers: [
      {
        name: 'context7', status: 'ok', server: { name: 'Context7', version: '4.7.3' }, toolsHash: 'efa09f9ae72e', toolCount: 3,
        tools: [
          { name: 'resolve-library-id', description: 'Resolves a package name to a Context7 library ID.', params: ['query', 'libraryName'], required: ['query', 'libraryName'] },
          { name: 'query-docs', description: 'Retrieves documentation and code examples.', params: ['libraryId', 'query', 'language'], required: ['libraryId', 'query'] },
        ],
      },
      { name: 'local-files', status: 'not-probed', error: 'stdio servers start inside the task container' },
    ],
  },
} as typeof profiles[number])
profiles.push({
  ...profiles[1], id: 'claude-failing-mcp', digest: 'b'.repeat(64), mcp: ['broken-mcp'],
  mcpTools: {
    probedAt: '2026-11-25T19:02:00.000Z',
    servers: [{ name: 'broken-mcp', status: 'error', error: 'HTTP 401 for initialize' }],
  },
} as typeof profiles[number])
profiles.push({ ...profiles[1], id: 'claude-unprobed-mcp', digest: 'c'.repeat(64), mcp: ['unprobed'] } as typeof profiles[number])
const combinedData={...reportFixture,job:'My harness comparison',rows:reportFixture.rows.slice(0,1)} as ReportData
const combinedProject=await initialReportProject(combinedData,'combined-report','My harness comparison')
process.env.VITE_CONVEX_URL='https://wizard-test.convex.cloud'
process.env.VITE_HEVAL_STATIC_SITE='1'
const cacheDir=mkdtempSync(join(tmpdir(),'openeval-evaluation-ui-cache-'))
const server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},plugins:[{
 name:'evaluation-test-adapters',enforce:'pre',
 resolveId(source){if(source==='convex/react')return '\0wizard-convex';if(source==='../AuthBoundary'||source==='./AuthBoundary')return '\0wizard-auth'},
 load(id){
 if(id==='\0wizard-auth')return `import React from 'react';import {AuthContext} from '/src/auth.ts';const auth={configured:true,isLoading:false,user:{id:'test',email:'test@example.invalid'},signIn:async()=>{},signOut:async()=>{},getAccessToken:async()=> 'test'};export function AuthBoundary({children}){return React.createElement(AuthContext.Provider,{value:auth},children(auth))}`
 if(id!=='\0wizard-convex')return
 return `import {useState,useEffect} from 'react';import {getFunctionName} from 'convex/server';export function useConvexConnectionState(){return {isWebSocketConnected:true}};export class ConvexReactClient{};export function ConvexProviderWithAuth({children}){return children};export function useConvexAuth(){return {isLoading:false,isAuthenticated:true}};
 const profiles=${JSON.stringify(profiles)};let cache=JSON.parse(localStorage.getItem('wizard-test')||'null')||{count:0,experiment:null};
 const machine={modelCatalog:${JSON.stringify(catalog)},id:'worker',name:'Linux worker',ready:true,revoked:false,lastSeen:Date.now(),health:'Ready',profiles,enabled:true,machine:'laptop',icon:null,activeRun:null};
 function commit(){localStorage.setItem('wizard-test',JSON.stringify(cache));window.dispatchEvent(new Event('wizard-change'))}
 window.addEventListener('monitor-test',()=>{cache=JSON.parse(localStorage.getItem('wizard-test'));commit()});
 export function useQuery(ref,args){const [state,setState]=useState(cache);useEffect(()=>{const fn=()=>setState({...cache});window.addEventListener('wizard-change',fn);return()=>window.removeEventListener('wizard-change',fn)},[]);const n=getFunctionName(ref);
 if(args==='skip')return undefined;
 if(n==='managedComparisons:catalog')return state.managed??{available:false,configured:false,permitted:false,online:false,policy:null};
 if(n==='managedComparisons:get')return state.managedJob;
 if(n==='baselines:get')return state.baseline;
 if(n==='managedComparisons:list')return state.jobs??[];
 if(n==='baselines:list')return state.baselines??[];
 if(n==='reportProjects:team')return {members:[],invites:[]};
 if(n==='presentationExports:list')return [];if(n==='presentationExports:available')return false;
 if(n==='runners:pairingStatus')return null;
 if(n==='runners:monitoring')return state.monitoring?.[args.id]??null;
 if(n==='runners:runs')return state.runs??[];if(n==='reports:list')return state.reports??[];
 // An established account; the first-smoke checklist has its own smoke test.
 if(n==='onboarding:get')return {step:3,status:'completed'};
 if(n==='runners:list')return state.loading?undefined:[{...machine,...state.machine}];if(n==='experiments:list')return state.experiment?[{id:'experiment',title:state.experiment.title,runs:3,finished:0,failed:0,report:state.experiment.report,createdAt:1,setupRun:null}]:[];if(n==='experiments:get')return state.experiment;if(n==='reports:get')return args.id==='combined-report'&&!state.deletedReport?{id:'combined-report',title:'My harness comparison',data:${JSON.stringify(JSON.stringify(combinedData))},project:state.project??${JSON.stringify(JSON.stringify(combinedProject))},shareToken:state.shareToken??null,role:state.reportRole??'owner',version:state.reportVersion??0,publishedVersion:state.publishedVersion??null,updatedBy:null,evidence:[]}:null;throw Error('Unexpected query '+n)}
 export function useMutation(ref){return async args=>{const n=getFunctionName(ref);if(n==='reportProjects:saveDraft'){cache.project=args.document;cache.reportVersion=(cache.reportVersion??0)+1;commit();return {version:cache.reportVersion}}if(n==='reports:share'){cache.shareToken=args.token;cache.publishedVersion=cache.reportVersion??0;commit();return args.token}if(n==='reports:remove'){if(cache.deleteBlocked)throw Error('This report is a saved baseline. Baseline reports must be retained.');cache.deletedReport=true;commit();return}if(n==='reports:revoke'){cache.shareToken=null;commit();return}if(n==='reportProjects:publish'){cache.publishedVersion=cache.reportVersion??0;commit();return}if(n==='reports:save'){cache.imported=args;commit();return 'combined-report'}if(n==='managedComparisons:create'){cache.managedInput=args;cache.managedJob={id:'managed-fixture',title:args.title,spec:args.spec,status:'queued',message:'Waiting for a managed worker',experiment:null,deadline:0};commit();return 'managed-fixture'}if(n==='managedComparisons:cancel'){cache.managedJob.status='cancelled';cache.managedJob.message='Cancelled before provisioning';commit();return}if(n==='baselines:save'){cache.baseline={_id:'baseline-fixture',title:args.title,goal:cache.experiment.goal,experiment:'experiment',report:'combined-report',taskSet:cache.experiment.cells[0].profile.taskSet,attempts:cache.input.attempts,runSettings:cache.input.runSettings,profiles:cache.experiment.cells.map(c=>c.profile),results:cache.experiment.cells.map(c=>({profile:c.profile,status:c.status,result:c.result}))};commit();return 'baseline-fixture'}if(n==='experiments:create'){cache.count++;cache.input=args;cache.experiment={id:'experiment',title:args.title,goal:args.goal??'custom',baseline:args.baseline??null,machine:'Linux worker',online:true,lastSeen:Date.now(),report:null,cells:args.profiles.map(p=>({id:p.id,profile:profiles.find(x=>x.id===p.id),attempts:args.attempts,runSettings:args.runSettings,status:'queued',phase:'Queued',report:null,result:null}))};commit();return 'experiment'}if(n==='experiments:cancel'){cache.experiment.cells.forEach(c=>{if(c.status==='queued')c.status='cancelled'});cache.experiment.report='combined-report';commit();return}if(n==='runners:setEnabled'){machine.enabled=args.enabled;commit();return}if(n==='runners:setIcon'){machine.icon=args.icon;commit();return}throw Error('Unexpected mutation '+n)}}`
 }
}]})
await server.listen()
const browser=await chromium.launch(),context=await browser.newContext({viewport:{width:1440,height:1000}}),errors:string[]=[]
let page=await context.newPage()
page.on('pageerror',e=>errors.push(e.message))
async function stage(name:string){if(capture)await page.locator('.evaluation-wizard').first().screenshot({path:`${capture}/${name}.png`})}
async function captureScreen(name:string) {
 if(!capture)return
 const original=page.viewportSize()!
 for(const [size,width,height] of [['desktop',1440,1000],['tablet',900,1000],['mobile',390,844]] as const){
  await page.setViewportSize({width,height})
  await page.evaluate(async()=>{(document.activeElement as HTMLElement)?.blur();window.scrollTo({top:0,behavior:'instant'});await document.fonts.ready;await new Promise(requestAnimationFrame)})
  await page.screenshot({path:`${capture}/${name}-${size}.png`,fullPage:true})
 }
 await page.setViewportSize(original)
}

async function account(update:Record<string,unknown>){await page.evaluate(update=>{const s=JSON.parse(localStorage.getItem('wizard-test')||'{"count":0,"experiment":null}');Object.assign(s,update);localStorage.setItem('wizard-test',JSON.stringify(s));window.dispatchEvent(new Event('monitor-test'))},update)}
try {
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations?custom=1`,{waitUntil:'networkidle'})
 await expect(page.getByRole('heading',{name:'Configure evaluation'})).toBeVisible()
 await account({loading:true})
 await expect(page.getByRole('status').filter({hasText:'Loading computer options'})).toContainText('Wait for your workspace')
 await account({loading:false})
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 for(const name of ['Codex CLI','Claude Code','Pi Agent'])await page.getByRole('checkbox',{name:new RegExp(name)}).check()
 await expect(page.getByRole('checkbox',{name:'Opus 5.5',exact:true})).toBeDisabled()
 await page.getByRole('checkbox',{name:'GLM-5.3',exact:true}).check()
 await expect(page.getByText(/Claude Code \+ zai\/glm-5.3 is not configured/)).toBeVisible()
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await expect(page.getByText('Choose between 1 and 0 attempts for this selection.')).toHaveCount(0)
 await expect(page.getByText('3 selected combinations · 2 not configured',{exact:true})).toBeVisible()
 await expect(page.getByRole('status').filter({hasText:'Resolve the 2 unconfigured combinations'})).toBeVisible()
 await expect(page.locator('.evaluation-run-summary')).not.toContainText('1 trials, up to')
 await stage('incompatible-selection')
 await page.getByRole('checkbox',{name:'GLM-5.3',exact:true}).uncheck()
 await page.getByRole('checkbox',{name:'DeepSeek V4.1 Flash',exact:true}).check()
 await page.getByLabel('Serving vendor for DeepSeek V4.1 Flash').selectOption('baseten')
 await expect(page.getByText(/Claude Code \+ deepseek.*is not configured for baseten/)).toBeVisible()
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await page.getByLabel('Serving vendor for DeepSeek V4.1 Flash').selectOption('particle')
 await expect(page.getByLabel('Attempts per task')).not.toBeVisible()
 await page.getByText('Advanced settings',{exact:true}).click()
 await page.getByLabel('Attempts per task').fill('2')
 await page.getByLabel('Parallel trials per run').fill('0')
 await expect(page.getByRole('alert')).toContainText('whole numbers')
 await page.getByLabel('Parallel trials per run').fill('2')
 await page.getByLabel('Retries per trial error').fill('1')
 await page.getByLabel('CPUs per trial').fill('2')
 await page.getByLabel('RAM per trial (MiB)').fill('4096')
 await page.getByLabel('Run deadline (minutes)').fill('120')
 await page.getByLabel('Experiment name').fill('My harness comparison')
 await expect(page.getByText('6 trials, up to 2 at a time within each run.',{exact:true})).toBeVisible()
 await expect(page.getByRole('cell',{name:'120 min',exact:true})).toHaveCount(3)
 await account({machine:{ready:false,health:'Harbor is unavailable'}})
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await expect(page.getByRole('alert')).toContainText('Worker not ready: Harbor is unavailable')
 await expect(page.getByRole('alert').getByRole('link',{name:'Runner setup'})).toHaveAttribute('href','/machines?setup=1&worker=worker')
 await stage('not-ready')
 await account({machine:{ready:true,lastSeen:0}})
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await stage('offline')
 await account({machine:{ready:true,lastSeen:Date.now()}})
 await page.setViewportSize({width:390,height:844})
 await stage('mobile-compatible-selection')
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Wizard fits a narrow viewport')
 await page.setViewportSize({width:1440,height:1000})
 await stage('compatible-selection')
 await page.getByLabel('Experiment name').focus()
 await page.keyboard.press('Tab')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeFocused()
 await page.keyboard.press('Enter')
 await expect(page.getByRole('heading',{name:'My harness comparison',exact:true})).toBeVisible()
 const experimentUrl=page.url()
 await page.close()
 page=await context.newPage()
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto(experimentUrl)
 await expect(page.getByRole('heading',{name:'My harness comparison',exact:true})).toBeVisible()
 const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!))
 assert.deepEqual(saved.input.runSettings,{concurrency:2,retries:1,cpus:2,memoryMb:4096,timeoutSeconds:7200})
 assert.equal(saved.count,1);assert.equal(saved.input.profiles.length,3);assert.equal(saved.input.attempts,2)
 await page.clock.install()
 await page.clock.pauseAt(new Date())
 await page.evaluate(()=>{
   const s=JSON.parse(localStorage.getItem('wizard-test')!), now=Date.now()
   s.experiment.cells[0].status='running'
   s.monitoring={codex:{sequence:1,sampledAt:now,receivedAt:now,counts:{total:200,finished:2,passed:1,failed:0,errors:1,running:1,pending:197},trials:[{id:'file-edit__one',state:'passed',startedAt:now-25000,updatedAt:now-20000,finishedAt:now-20000},{id:'network-build__two',state:'error',startedAt:now-19000,updatedAt:now-15000,finishedAt:now-15000},{id:'test-fix__three',state:'running',startedAt:now-10000,updatedAt:now-10000}],events:[{sequence:1,at:now-20000,trial:'file-edit__one',state:'passed'},{sequence:2,at:now-15000,trial:'network-build__two',state:'error'},{sequence:3,at:now-10000,trial:'test-fix__three',state:'running'}]}}
   localStorage.setItem('wizard-test',JSON.stringify(s));window.dispatchEvent(new Event('monitor-test'))
 })
 await expect(page.getByText('2 / 200 trials finished',{exact:true})).toBeVisible()
 await page.getByText('Task activity and live log',{exact:true}).click()
 await expect(page.getByRole('log')).toHaveCount(0) // No incessant screen-reader announcements.
 await expect(page.getByRole('list',{name:'Task activity log'})).toContainText('Execution error')
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('wizard-test')!);s.monitoring.codex.receivedAt=0;localStorage.setItem('wizard-test',JSON.stringify(s));window.dispatchEvent(new Event('monitor-test'))})
 await expect(page.getByText('Monitoring delayed',{exact:true})).toBeVisible()
 const runningTimer=()=>page.getByRole('row').filter({hasText:'test-fix__three'}).getByRole('cell').last()
 await expect(runningTimer()).toHaveText('10s')
 await page.clock.runFor(25_000)
 await expect(runningTimer()).toHaveText('10s')
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('wizard-test')!);s.experiment.lastSeen=0;localStorage.setItem('wizard-test',JSON.stringify(s));window.dispatchEvent(new Event('monitor-test'))})
 await expect(page.getByText('Worker offline',{exact:true})).toBeVisible()
 await page.clock.runFor(10_000)
 await expect(runningTimer()).toHaveText('10s')
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('wizard-test')!);s.experiment.lastSeen=Date.now();s.experiment.cells[0].status='cancelled';localStorage.setItem('wizard-test',JSON.stringify(s));window.dispatchEvent(new Event('monitor-test'))})
 await expect(page.getByRole('cell',{name:'Unfinished',exact:true})).toBeVisible()
 await page.clock.runFor(10_000)
 await expect(runningTimer()).toHaveText('10s')
 await page.reload()
 await expect(page.getByText('2 / 200 trials finished',{exact:true})).toBeVisible()
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('wizard-test')!);s.experiment.cells[0]={...s.experiment.cells[0],status:'completed',report:'saved-report',result:{passed:2,trials:2,medianSeconds:5,reportedCost:null}};localStorage.setItem('wizard-test',JSON.stringify(s))})
 await page.reload()
 await expect(page.getByRole('link',{name:'Inspect this run'})).not.toBeVisible()
 await page.locator('.run-accordion > summary').first().press('Enter')
 await expect(page.getByRole('link',{name:'Inspect this run'})).toBeVisible()
 await expect(page.getByRole('link',{name:'Inspect this run'})).toHaveAttribute('href','/reports?id=saved-report')
 await page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('wizard-test')!);s.experiment.lastSeen=0;localStorage.setItem('wizard-test',JSON.stringify(s))})
 await page.reload()
 await expect(page.getByText(/Worker offline./)).toBeVisible()
 await page.getByRole('button',{name:'Cancel unfinished runs'}).click()
 await expect(page.getByText('3 of 3 runs finished',{exact:false})).toBeVisible()
 await expect(page.getByRole('navigation',{name:'Report workspace'})).toBeVisible()
 await page.getByRole('navigation',{name:'Report workspace'}).getByRole('link',{name:'Share',exact:true}).click()
 await expect(page.getByRole('button',{name:'Create share link'})).toBeVisible()
 // The combined result remains available to the report editor.
 await page.clock.resume()
 await page.goto(`${server.resolvedUrls!.local[0]}studio?report=combined-report`,{waitUntil:'networkidle'})
 await expect(page.getByRole('heading', { name: 'My harness comparison', exact: true })).toBeVisible()
 await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeVisible()
 // Every approved model can be selected, even without published reference metadata.
 await account({count:0,experiment:null,input:null,machine:{ready:true,lastSeen:Date.now(),profiles}})
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations?custom=1`,{waitUntil:'networkidle'})
 await page.getByRole('checkbox',{name:/Codex CLI/}).check()
 await page.getByRole('checkbox',{name:/Claude Code/}).check()
 await page.getByRole('checkbox',{name:configuredModel,exact:true}).check()
 await page.getByLabel('Experiment name').fill('Configured model comparison')
 await expect(page.locator('.model-inspector')).toContainText('Rates and capabilities are unavailable')
 await account({machine:{ready:true,lastSeen:Date.now(),profiles:profiles.filter(p=>p.model!==configuredModel)}})
 await expect(page.locator('.model-inspector')).toContainText('This model is no longer configured')
 await expect(page.getByRole('checkbox',{name:configuredModel,exact:true})).toBeChecked()
 await expect(page.getByRole('checkbox',{name:configuredModel,exact:true})).toBeEnabled()
 await page.getByRole('checkbox',{name:'DeepSeek V4.1 Flash',exact:true}).check()
 await page.getByLabel('Serving vendor for DeepSeek V4.1 Flash').selectOption('particle')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await page.getByRole('checkbox',{name:configuredModel,exact:true}).click()
 await expect(page.getByRole('checkbox',{name:configuredModel,exact:true})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeEnabled()
 // Reference models also remain removable after their worker profiles disappear.
 await account({machine:{ready:true,lastSeen:Date.now(),profiles:profiles.filter(p=>p.model!=='deepseek/deepseek-v4.1-flash')}})
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await expect(page.getByRole('checkbox',{name:'DeepSeek V4.1 Flash',exact:true})).toBeEnabled()
 await page.getByRole('checkbox',{name:'DeepSeek V4.1 Flash',exact:true}).uncheck()
 await expect(page.getByRole('checkbox',{name:'DeepSeek V4.1 Flash',exact:true})).toBeDisabled()
 await account({machine:{ready:true,lastSeen:Date.now(),profiles}})
 await page.getByRole('checkbox',{name:configuredModel,exact:true}).check()
 await page.getByLabel(`Serving vendor for ${configuredModel}`).selectOption('worker-secondary')
 await expect(page.getByText(/Claude Code \+ acme\/worker-approved-model is not configured for worker-secondary/)).toBeVisible()
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 // A removed vendor remains visible until the user chooses the surviving route.
 await account({machine:{ready:true,lastSeen:Date.now(),profiles:profiles.filter(p=>p.vendor!=='worker-secondary')}})
 await expect(page.getByLabel(`Serving vendor for ${configuredModel}`)).toHaveValue('worker-secondary')
 await expect(page.getByLabel(`Serving vendor for ${configuredModel}`).locator('option:checked')).toContainText('no longer configured')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeDisabled()
 await page.getByLabel(`Serving vendor for ${configuredModel}`).selectOption('worker-primary')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeEnabled()
 await account({machine:{ready:true,lastSeen:Date.now(),profiles}})
 await page.getByLabel(`Serving vendor for ${configuredModel}`).selectOption('worker-secondary')
 await page.getByRole('checkbox',{name:/Claude Code/}).uncheck()
 await page.getByLabel('Experiment name').fill('Configured model comparison')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeEnabled()
 await page.getByRole('button',{name:'Start experiment',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Configured model comparison',exact:true})).toBeVisible()
 const configured=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!))
 assert.equal(configured.count,1)
 assert.deepEqual(configured.input.profiles,[{id:'codex-custom-secondary',digest:profiles[0].digest}])
 assert.equal(configured.experiment.cells[0].profile.model,configuredModel)
 assert.equal(configured.experiment.cells[0].profile.vendor,'worker-secondary')
 // Custom labels must not read inherited Object properties as vendor preferences.
 await account({count:0,experiment:null,input:null,machine:{ready:true,lastSeen:Date.now(),profiles}})
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations?custom=1`,{waitUntil:'networkidle'})
 await page.getByRole('checkbox',{name:/Codex CLI/}).check()
 await page.getByRole('checkbox',{name:'constructor',exact:true}).check()
 await page.getByLabel('Experiment name').fill('Custom model label')
 await expect(page.locator('.model-inspector')).toContainText('Run via worker-primary')
 await expect(page.getByRole('button',{name:'Start experiment',exact:true})).toBeEnabled()
 await page.getByRole('button',{name:'Start experiment',exact:true}).click()
 const inherited=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!))
 assert.deepEqual(inherited.input.profiles,[{id:'codex-inherited-name',digest:profiles[0].digest}])
 // Guided comparisons authorize a complete pair, invalidate stale approval consent,
 // preserve a baseline, and support a separately configured managed beta.
 await account({count:0,experiment:null,input:null,machine:{ready:true,lastSeen:Date.now(),profiles}})
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations`,{waitUntil:'networkidle'})
 await expect(page.getByRole('heading',{name:'What do you want to compare?'})).toBeVisible()
 await page.getByLabel('First harness',{exact:true}).selectOption('codex')
 await page.getByLabel('Second harness',{exact:true}).selectOption('pi')
 await page.getByLabel('Model',{exact:true}).selectOption('deepseek/deepseek-v4.1-flash')
 await page.getByLabel('Serving vendor for first model').selectOption('particle')
 await page.getByLabel('Comparison name').fill('Guided comparison')
 await captureScreen('new-comparison')
 // MCP comparison shows the side-by-side tool list for each selected setup.
 await page.getByRole('radio',{name:/Compare MCP setups/}).check()
 const mcpPreview=page.getByRole('region',{name:'MCP tools the agent will see'})
 await expect(mcpPreview).toBeVisible()
 await page.getByLabel('First MCP setup',{exact:true}).selectOption('No MCP servers')
 await page.getByLabel('Second MCP setup',{exact:true}).selectOption('context7, local-files')
 await expect(mcpPreview).toContainText('uses only its built-in tools')
 await expect(mcpPreview).toContainText('Context7 4.7.3')
 await expect(mcpPreview).toContainText('resolve-library-id')
 await expect(mcpPreview.getByLabel('Arguments: libraryId, query, language (optional)')).toBeVisible()
 await expect(mcpPreview).toContainText('stdio · not probed')
 // A shortened list says so instead of presenting itself as complete.
 await expect(mcpPreview).toContainText('3 tools')
 await expect(mcpPreview).toContainText('Showing 2 of 3 tools.')
 if(capture)await mcpPreview.screenshot({path:`${capture}/mcp-tool-list.png`})
 // The same tools as a tree: harness → server → tool, with server branches collapsible.
 await mcpPreview.getByRole('button',{name:'Tree'}).click()
 await expect(mcpPreview.getByRole('button',{name:'Tree'})).toHaveAttribute('aria-pressed','true')
 const mcpTree=mcpPreview.getByRole('list',{name:/Second setup .* tool tree/})
 await expect(mcpTree).toContainText('Context7 4.7.3')
 await expect(mcpTree).toContainText('resolve-library-id')
 await expect(mcpTree).toContainText('stdio · not probed')
 await expect(mcpTree).toContainText('Showing 2 of 3 tools.')
 if(capture)await mcpPreview.screenshot({path:`${capture}/mcp-tool-tree.png`})
 await mcpTree.getByText('Context7 4.7.3').click()
 await expect(mcpTree.getByText('resolve-library-id')).toBeHidden()
 await mcpPreview.getByRole('button',{name:'List'}).click()
 await expect(mcpPreview).toContainText('resolve-library-id')
 await page.getByLabel('First MCP setup',{exact:true}).selectOption('broken-mcp')
 await expect(mcpPreview).toContainText('HTTP 401 for initialize')
 await page.getByLabel('First MCP setup',{exact:true}).selectOption('unprobed')
 await expect(mcpPreview).toContainText('Tool list not recorded yet')
 await page.setViewportSize({width:390,height:844})
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'MCP tool list fits a narrow viewport')
 await page.getByLabel('Second MCP setup',{exact:true}).selectOption('context7, local-files')
 await mcpPreview.getByRole('button',{name:'Tree'}).click()
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'MCP tool tree fits a narrow viewport')
 if(capture)await mcpPreview.screenshot({path:`${capture}/mcp-tool-tree-mobile.png`})
 await mcpPreview.getByRole('button',{name:'List'}).click()
 await page.setViewportSize({width:1440,height:1000})
 await page.getByRole('radio',{name:/Compare harnesses/}).check()
 await page.getByLabel('First harness',{exact:true}).selectOption('codex')
 await page.getByLabel('Second harness',{exact:true}).selectOption('pi')
 await page.getByLabel('Model',{exact:true}).selectOption('deepseek/deepseek-v4.1-flash')
 await page.getByLabel('Serving vendor for first model').selectOption('particle')
 await page.getByLabel('Comparison name').fill('Guided comparison')
 const consent=page.getByRole('checkbox',{name:/I reviewed these combinations/})
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeDisabled()
 await consent.check()
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeEnabled()
 const changedProfiles=profiles.map(p=>p.id==='codex'?{...p,digest:'e'.repeat(64)}:p)
 await account({machine:{ready:true,lastSeen:Date.now(),profiles:changedProfiles}})
 await expect(consent).not.toBeChecked()
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeDisabled()
 await consent.check()
 await page.getByRole('button',{name:'Run comparison',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Guided comparison',exact:true})).toBeVisible()
 const guided=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!))
 assert.equal(guided.input.goal,'harnesses');assert.equal(guided.input.profiles.length,2)
 assert.equal(guided.input.profiles[0].digest,'e'.repeat(64))
 await account({experiment:{...guided.experiment,report:'combined-report',cells:guided.experiment.cells.map((c:Record<string,unknown>)=>({...c,status:'completed',result:{trials:1,passed:1,versions:['fixture'],reportedCost:null}}))}})
 await page.getByRole('button',{name:'Set as baseline',exact:true}).click()
 await page.getByRole('link',{name:'Run another comparison against this baseline'}).click()
 await expect(page.getByRole('heading',{name:'Repeat Guided comparison'})).toBeVisible()
 await expect(page.getByLabel('Task set',{exact:true})).toBeDisabled()
 await expect(page.getByLabel('Comparison name')).toHaveValue('Guided comparison repeat')
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeDisabled()
 const savedBaseline=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!).baseline)
 await account({baseline:{...savedBaseline,attempts:2},machine:{ready:true,lastSeen:Date.now(),profiles:changedProfiles.map(p=>({...p,maxAttempts:1}))}})
 await page.reload()
 await expect(page.getByRole('status')).toContainText('Requested attempts exceed')
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeDisabled()
 await account({managed:{available:true,configured:true,permitted:true,online:true,policy:{benchmark:'tblite-smoke',taskSet:'2683c14c21a9f9b797e0a576efd7993c5d5d15f54660a761c860c750a30bc762',tasks:5,harnesses:['codex','pi'],models:['test/model','test/other'],maxBudgetUsd:5,maxMinutes:30}}})
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations`,{waitUntil:'networkidle'})
 await expect(page.getByRole('radio',{name:/Managed cloud/})).toBeChecked()
 await page.getByLabel('Comparison name').fill('Managed model comparison')
 await page.getByRole('radio',{name:/Compare models/}).check()
 await page.getByRole('checkbox',{name:/I reviewed these combinations/}).check()
 await expect(page.getByRole('button',{name:'Run comparison',exact:true})).toBeEnabled()
 await page.getByRole('button',{name:'Run comparison',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Managed model comparison',exact:true})).toBeVisible()
 const managedInput=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!).managedInput)
 assert.equal(managedInput.spec.goal,'models');assert.deepEqual(managedInput.spec.models,['test/model','test/other'])
 assert.equal(managedInput.spec.harnesses.length,1);assert.equal(managedInput.spec.budgetUsd,2)
 await page.getByRole('button',{name:'Cancel comparison',exact:true}).click()
 await expect(page.getByRole('status')).toContainText('Cancelled before provisioning')
 const stateForRepeat=await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!))
 await account({baseline:{...stateForRepeat.baseline,execution:'managed',taskSet:stateForRepeat.managed.policy.taskSet,attempts:1,runSettings:{concurrency:1,retries:0,timeoutSeconds:600},profiles:[{...profiles[0],agent:'codex',model:'test/model'},{...profiles[2],agent:'pi',model:'test/model'}]}})
 await page.goto(`${server.resolvedUrls!.local[0]}evaluations?baseline=baseline-fixture`,{waitUntil:'networkidle'})
 await expect(page.getByRole('radio',{name:/Managed cloud/})).toBeChecked()
 await expect(page.getByLabel('Comparison execution time (minutes)')).toBeDisabled()
 await expect(page.getByLabel('Comparison execution time (minutes)')).toHaveValue('20')
 // The unified Library joins the managed job, experiment and reports by ID.
 const finishedExperiment={...guided.experiment,managed:{id:'managed-fixture',status:'cleanup',message:'Deleting managed worker'},report:'combined-report',cells:guided.experiment.cells.map((c:Record<string,unknown>)=>({...c,status:'completed',report:'child-report',result:{trials:1,passed:1,versions:['fixture'],reportedCost:null}}))}
 const libraryJob={id:'managed-fixture',title:'Guided comparison',spec:managedInput.spec,status:'cleanup',message:'Deleting managed worker',experiment:'experiment',createdAt:1,baseline:null,deadline:0}
 await account({experiment:finishedExperiment,managedJob:libraryJob,jobs:[libraryJob],baselines:[{id:'baseline-fixture',title:'Guided comparison',experiment:'experiment',report:'combined-report',createdAt:1}],baseline:savedBaseline,runs:[{id:'child',experiment:'experiment',report:'child-report',status:'completed',profile:profiles[0],createdAt:1}],reports:[{id:'combined-report',title:'My harness comparison',trials:2,createdAt:1,shared:false,role:'owner'},{id:'child-report',title:'Child report',trials:1,createdAt:1,shared:false,role:'owner'}]})
 await page.goto(`${server.resolvedUrls!.local[0]}library`,{waitUntil:'networkidle'})
 const library=page.getByRole('region',{name:'Library items'})
 await expect(library.locator('.library-items > li')).toHaveCount(1)
 await captureScreen('library')
 await expect(library).toContainText('Deleting managed worker')
 await expect(library.getByRole('link',{name:'Compare against baseline'})).toBeVisible()
 await page.getByLabel('Search Library').fill('absent name')
 await expect(library).toContainText('No items match')
 await page.getByLabel('Search Library').fill('')
 await page.getByLabel('Show',{exact:true}).selectOption('running')
 await expect(library.locator('.library-items > li')).toHaveCount(1)
 await library.getByRole('link',{name:/My harness comparison/}).click()
 await expect(page.getByRole('navigation',{name:'Report workspace'})).toBeVisible()
 await expect(page.getByRole('button',{name:'Cancel comparison',exact:true})).toBeDisabled()
 await captureScreen('results')
 // Editing stays in the report workspace. Visiting Share never publishes edits.
 await page.goto(`${server.resolvedUrls!.local[0]}library?report=combined-report`,{waitUntil:'networkidle'})
 const tabs=page.getByRole('navigation',{name:'Report workspace'})
 await tabs.getByRole('link',{name:'Analyze',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save draft',exact:true})).toBeDisabled()
 if(capture)await expect(page.locator('.report-editor .canvas svg')).toBeVisible()
 await captureScreen('analysis')
 await page.locator('#f-project-name').fill('Unsaved chart name')
 await tabs.getByRole('link',{name:'Share',exact:true}).click()
 await expect(page.getByText('You have unsaved chart changes.',{exact:false})).toBeVisible()
 await page.getByRole('button',{name:'Create share link',exact:true}).click()
 await expect(page.getByLabel('Share link',{exact:true})).toBeVisible()
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!).project??null),null,'Sharing does not save an unsaved chart')
 await captureScreen('share')
 await tabs.getByRole('link',{name:'Analyze',exact:true}).click()
 await expect(page.locator('#f-project-name')).toHaveValue('Unsaved chart name')
 await page.getByRole('button',{name:'Save draft',exact:true}).click()
 await expect(page.getByText('Draft saved online · version 1',{exact:true})).toBeVisible()
 await tabs.getByRole('link',{name:'Share',exact:true}).click()
 await expect(page.getByRole('button',{name:'Publish saved draft',exact:true})).toBeEnabled()
 await page.getByRole('button',{name:'Publish saved draft',exact:true}).click()
 await expect(page.getByText('Saved draft published. Shared viewers now see this version.',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Revoke link',exact:true}).click()
 await page.getByRole('button',{name:'Yes, revoke link',exact:true}).click()
 await expect(page.getByRole('button',{name:'Create share link',exact:true})).toBeVisible()
 await tabs.getByRole('link',{name:'Export',exact:true}).click()
 await expect(page.getByLabel('Question',{exact:true})).toBeVisible()
 await captureScreen('export')
 const download=page.waitForEvent('download')
 await page.getByRole('button',{name:'Download results JSON',exact:true}).click()
 assert.equal((await download).suggestedFilename(),'openeval-results.json')
 await page.goBack()
 await expect(tabs.getByRole('link',{name:'Share',exact:true})).toHaveAttribute('aria-current','page')
 await tabs.getByRole('link',{name:'Analyze',exact:true}).click()
 await expect(page.locator('#f-project-name')).toHaveValue('Unsaved chart name')
 await page.setViewportSize({width:390,height:844})
 const settingsToggle=page.getByRole('button',{name:'Chart settings',exact:true})
 await expect(settingsToggle).toHaveAttribute('aria-expanded','false')
 await settingsToggle.click()
 await expect(page.locator('#f-project-name')).toHaveValue('Unsaved chart name')
 await expect(settingsToggle).toHaveAttribute('aria-expanded','true')
 await settingsToggle.click()
 await expect(page.locator('#f-project-name')).not.toBeVisible()
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Unified editor fits a narrow viewport')
 await account({reportRole:'viewer'})
 await tabs.getByRole('link',{name:'Share',exact:true}).click()
 await expect(page.getByRole('button',{name:'Create share link',exact:true})).toHaveCount(0)
 await expect(page.getByRole('heading',{name:'Sharing is managed by the owner'})).toBeVisible()
 await tabs.getByRole('link',{name:'Export',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save draft',exact:true})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'Download results JSON',exact:true})).toBeVisible()
 // Imports enter the same workspace after an explicit data review.
 await account({reportRole:'owner'})
 await page.goto(`${server.resolvedUrls!.local[0]}library?import=1`,{waitUntil:'networkidle'})
 await page.getByLabel('Choose Harbor JSON').setInputFiles({name:'results.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(combinedData))})
 await expect(page.getByRole('heading',{name:'Review before saving',exact:true})).toBeVisible()
 await page.getByLabel('Report title').fill('Imported comparison')
 await captureScreen('import')
 await page.getByRole('button',{name:'Save private report',exact:true}).click()
 await expect(page.getByRole('navigation',{name:'Report workspace'})).toBeVisible()
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('wizard-test')!).imported.title),'Imported comparison')
 assert.deepEqual(errors,[])
 await page.goto(`${server.resolvedUrls!.local[0]}library?report=combined-report&tab=share`,{waitUntil:'networkidle'})
 await account({reportRole:'viewer'})
 await expect(page.getByRole('button',{name:'Delete report',exact:true})).toHaveCount(0)
 await account({reportRole:'owner',deleteBlocked:true})
 await page.getByRole('button',{name:'Delete report',exact:true}).click()
 const remove=page.getByRole('button',{name:'Permanently delete report',exact:true})
 await expect(remove).toBeDisabled()
 await page.getByLabel('Type the report title to confirm').fill('My harness comparison')
 await remove.click()
 await expect(page.getByRole('alert')).toContainText('saved baseline')
 await account({deleteBlocked:false})
 await remove.click()
 await expect(page).toHaveURL(/\/library$/)
 console.log('PASS: guided/custom comparisons, live progress, baseline repeats, unified Library, preserved drafts, publish/revoke, exports, viewer access, imports and mobile; simulated auth/provider transport.')
}finally{await browser.close();await server.close();rmSync(cacheDir,{recursive:true,force:true})}
