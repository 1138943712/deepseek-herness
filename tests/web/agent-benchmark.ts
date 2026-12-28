/** 本机真实验收，有费用。仅 --live 且逐题标记不存在时允许发送，永不补发。 */
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {networkInterfaces} from 'node:os'
import {parseEnv} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import {chromium,type Browser} from 'playwright-core'
import {credentials} from '../../scripts/enterprise.ts'
import {sql,live} from '../../scripts/pilot-backup.ts'
import {lanOrigin,type Slot} from '../../packages/contracts/session.ts'
import {sourceIdentifier} from '../../packages/contracts/agent-source.ts'
import {analyze} from '../../packages/contracts/memory-rules.ts'
import {isMemory,fields} from '../../packages/contracts/memory.ts'
import {intentRoute} from '../../apps/gateway/intent-route.ts'
import {blockedChat} from '../../apps/gateway/deepseek-chat.ts'
import {cases,suiteId,type Exercise} from '../gateway/agent-benchmark.ts'

const hash=(...v:unknown[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const owner={a:101,b:102}
const query=(q:string)=>sql(live,"BEGIN READ ONLY;SET LOCAL statement_timeout='10s';"+q+';ROLLBACK')
const write=(path:string,value:unknown)=>writeFileSync(path,JSON.stringify(value)+'\n',{mode:0o600,flag:'wx',flush:true})
let stage='参数与固定题库'

async function login(browser:Browser,origin:string,slot:Slot) {
  stage=slot+' 登录'
  const context=await browser.newContext({locale:'zh-CN',viewport:{width:1440,height:1150}})
  const page=await context.newPage()
  page.setDefaultTimeout(21000)
  await page.goto(origin+'/portal')
  assert.equal(new URL(page.url()).origin,origin)
  const {username,password}=credentials(slot)
  await page.locator('#username').fill(username)
  await page.locator('#password').fill(password)
  await page.locator('#login').click()
  await page.locator('#chat-mode').filter({hasText:/DeepSeek/u}).waitFor()
  assert.equal(await page.locator('#identity').textContent(),username)
  async function get(path:string,status=200,csrf='') {
    const r=await page.request.get(origin+'/api/v1/'+path,{maxRetries:0,maxRedirects:0,headers:csrf?{'X-CSRF-Token':csrf}:{}})
    try {
      assert.equal(r.status(),status)
      const obj:unknown=await r.json()
      assert.ok(fields(obj,['data','message','code']))
      if(status!==200)assert.equal(obj.data,null)
      else assert.equal(obj.code,200)
      return obj.data
    } finally {await r.dispose()}
  }
  const session=await get('session')
  assert.ok(session && typeof session==='object' && 'username' in session && session.username===username &&
    'liveChat' in session && session.liveChat && 'csrf' in session && typeof session.csrf==='string')
  for(const route of ['costs','deliveries']) await get('agent-settings/'+route,403,session.csrf)
  const frame=page.frameLocator('#workspace')
  const editor=frame.locator('[data-composer-input][contenteditable="true"]:visible').first()
  await editor.waitFor()
  const next=frame.getByText('继续',{exact:true}).first()
  if(await next.isVisible() && await next.evaluate(n=>!n.closest('[data-chat-flow]'))) await next.click()
  const composer=frame.locator('[data-image-composer]:visible').first()
  await composer.waitFor()
  async function memories() {
    const body=await get('memories?pageNum=1&pageSize=100')
    assert.ok(body && typeof body==='object' && 'total' in body && 'list' in body &&
      Array.isArray(body.list) && body.list.length && body.total===body.list.length && body.list.every(isMemory))
    return {ids:body.list.map(r=>r.memoryId),digest:hash(body.list.map(r=>hash(r)).sort())}
  }
  return {slot,frame,page,editor,composer,memories,get,csrf:session.csrf,flow:frame.locator('[data-chat-flow]')}
}
type User=Awaited<ReturnType<typeof login>>

async function isolate(u:User,v:User) {
  const mine=await u.memories(),other=await v.memories()
  for(const id of mine.ids)assert.ok(isMemory(await u.get('memories/'+id)))
  for(const id of other.ids)await u.get('memories/'+id,404)
  return mine.digest
}

// 只根据已确认的本轮输入摘要、员工和会话查询，不读取任何请求原文或服务商编号。
async function receipt(slot:Slot,session:string,event:string,input:string) {
  for(const h of [session,event,input]) assert.match(h,/^[a-f0-9]{64}$/u)
  const q=`SELECT json_build_object('stage',r.stage_code,'elapsedMs',
    round(extract(epoch FROM r.changed_at-e.created_at)*1000),
    'events',(SELECT json_agg(k.kind_code ORDER BY k.step_no,k.occurred_at,k.event_id)
       FROM app.agent_step_event k WHERE k.employee_id=e.employee_id AND k.event_key=e.event_key),
    'calls',(SELECT coalesce(json_agg(json_build_array(c.step_no,c.template_version,c.status_code,c.input_tokens,
       c.output_tokens,c.cache_hit_tokens,c.cache_miss_tokens,c.price_version,c.estimated_cost::text,c.cost::text)
       ORDER BY c.step_no),'[]'::json) FROM app.chat_usage c WHERE c.employee_id=e.employee_id AND c.event_key=e.event_key))
    FROM app.memory_event e JOIN app.agent_run r USING(employee_id,event_key)
    WHERE e.employee_id=${owner[slot]} AND e.session_key='${session}' AND e.event_key='${event}' AND r.input_hash='${input}'
      AND r.stage_code IN (40,50,60) AND NOT EXISTS(SELECT FROM app.memory_evidence z WHERE z.employee_id=e.employee_id AND z.event_key=e.event_key)
      AND NOT EXISTS(SELECT FROM app.memory_review z WHERE z.employee_id=e.employee_id AND z.event_key=e.event_key)`
  for(let attempt=0;attempt<8;attempt++) {
    const value=query(q)
    if(value) return JSON.parse(value) as unknown
    await wait(600)
  }
  throw Error('终态或原始消息未核实')
}

async function inspect(u:User,other:User,item:Exercise,file:string) {
  const {frame,flow,slot}=u
  stage=item.id+' 核对本轮、终态及跨员工访问'
  await flow.locator('[data-turn-tail="1"]').waitFor({timeout:165000})
  assert.equal(await flow.locator('[data-turn-tail]').count(),1)
  const sessionId=await frame.locator('[data-conversation-session]:visible').first().getAttribute('data-conversation-session')
  assert.ok(sourceIdentifier(sessionId))
  const row=(kind:string)=>flow.locator('[data-chat-turn="1"][data-chat-flow-kind="'+kind+'"]:visible').last()
  const user=row('user')
  assert.ok((await user.innerText()).includes(item.question))
  const node=await user.getAttribute('data-chat-node-key')
  assert.ok(node && node.startsWith('13:input-message'))
  const eventId=node.slice('13:input-message'.length)
  assert.ok(sourceIdentifier(eventId))
  const session=hash('chat',sessionId),event=hash('chat',sessionId,eventId)
  const run=await receipt(slot,session,event,hash(sessionId,eventId,item.question))
  const answer=await row('assistant-step').evaluate(el=>{
    const selector='p,li,tr,h1,h2,h3,h4,h5,h6,pre'
    return [...el.querySelectorAll<HTMLElement>(selector)].filter(n=>{
      const parent=n.parentElement?.closest(selector)
      return (!parent || !el.contains(parent)) && !n.closest('button,[hidden],blockquote') && n.getClientRects().length
    }).map(n=>n.innerText.trim()).join('\n')
  })
  assert.ok(answer.length && !blockedChat(answer,'benchmark-only-dummy'))
  assert.deepEqual(await other.get('agent-receipts?sessionId='+encodeURIComponent(sessionId),200,other.csrf),[])
  for(const account of [u,other]) {
    const rows=account.frame.locator('[data-row-key^="session:"]')
    const ids=await rows.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-row-key')))
    assert.equal(ids.includes('session:'+sessionId),account===u)
  }
  const result={id:item.id,slot,suiteId,session,event,run,answer}
  write(file+'.json',result)
  console.log(item.id,slot,JSON.stringify(run))
}

async function submit(u:User,v:User,item:Exercise,file:string) {
  const {frame,editor,composer,page}=u
  stage=item.id+' 新建会话'
  await frame.getByText('新会话',{exact:true}).first().click()
  await frame.getByText('探索未至之境',{exact:true}).waitFor()
  assert.equal(await u.flow.locator('[data-turn-tail]').count(),0)
  assert.equal(await composer.locator('[data-image-ref]').count(),0)
  assert.equal(await composer.locator('[data-image-ratio]').inputValue(),'')
  assert.equal((await editor.innerText()).trim(),'')
  await editor.focus()
  await page.keyboard.insertText(item.question)
  assert.equal(await editor.innerText(),item.question)
  const send=frame.getByRole('button',{name:'发送消息',exact:true})
  await send.waitFor()
  assert.ok(await send.isEnabled())
  stage=item.id+' 已登记，单次发送'
  write(file+'.sent',{suiteId,id:item.id,slot:item.slot,since:query('SELECT extract(epoch FROM clock_timestamp())')})
  await send.click()
  await inspect(u,v,item,file)
}

async function main() {
  const [mode,tag,...extra]=process.argv.slice(2)
  assert.ok(['--preflight','--live'].includes(mode) && /^[a-z0-9-]{1,30}$/u.test(tag) && !extra.length)
  assert.equal(suiteId,'a6cf698cd9cbc7abc557541124061deda59d02a30eb980c67f0e056cd52ec02f')
  for(const {question} of cases) {
    assert.ok(['chat','task'].includes(intentRoute(question)) && !analyze(question).candidates.length && !blockedChat(question,'benchmark-only-dummy'))
  }
  const ip=parseEnv(readFileSync('.env','utf8')).PILOT_LAN_IP
  assert.ok(Object.values(networkInterfaces()).flat().some(x=>x?.family==='IPv4' && !x.internal && x.address===ip))
  const origin=lanOrigin(ip)
  assert.ok(origin)
  process.umask(0o077)
  const path='.local/bench-'+tag
  if(!existsSync(path))mkdirSync(path,{mode:0o700})
  const st=lstatSync(path)
  assert.ok(st.isDirectory() && st.uid===process.getuid?.() && !(st.mode&0o077))
  const state=()=>query(`SELECT json_build_array((SELECT max(version_no) FROM app.schema_migration),
    (SELECT count(*) FROM app.image_task),(SELECT count(*) FROM app.image_attempt),app.agent_policy_snapshot())`)
  const before=state()
  const manifest=path+'/manifest.json'
  const config=JSON.stringify({suiteId,state:hash(before),origin:hash(origin)})
  if(existsSync(manifest)) assert.equal(readFileSync(manifest,'utf8').trim(),config)
  else if(mode==='--live') write(manifest,JSON.parse(config))
  const browser=await chromium.launch({channel:'chrome',headless:true})
  try {
    const a=await login(browser,origin,'a'),b=await login(browser,origin,'b')
    const ma=await isolate(a,b),mb=await isolate(b,a)
    console.log('题库、策略摘要与双账号隔离预检通过',suiteId,hash(JSON.parse(before)[3]))
    if(mode==='--preflight')return
    for(const item of cases){
      const file=path+'/'+item.id
      if(existsSync(file+'.sent')) {
        assert.ok(existsSync(file+'.json'),'有未核实记录，请只读检查原轮')
        continue
      }
      assert.ok(!existsSync(file+'.json'))
      assert.equal(state(),before)
      await submit(item.slot==='a'?a:b,item.slot==='a'?b:a,item,file)
    }
    assert.equal(await isolate(a,b),ma)
    assert.equal(await isolate(b,a),mb)
    assert.equal(state(),before)
    console.log('整组完成，偏好、策略和图片任务计数不变')
  } finally {await browser.close()}
}
if(import.meta.main) main().catch(error=>{
  console.error('验收停止，请核对原轮，不自动重发',stage,error instanceof Error?error.name:'error',
    error instanceof Error?error.stack?.match(/agent-benchmark.ts:\d+/gu):undefined)
  process.exitCode=1
})
