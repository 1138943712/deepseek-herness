/** sh scripts/test-image-runtime.sh --agent-team。双账号、隔离网络、只用合成模型。 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { readWork } from '../../apps/gateway/work-records.ts'
import { runCenter } from '../../apps/gateway/work-center.ts'
import { isTimeline } from '../../packages/contracts/work-center.ts'
import { pausedChat } from '../../packages/contracts/run-control.ts'
import type { ChatProgress } from '../../packages/contracts/chat-progress.ts'
import { controlRun,runCursorSql } from '../../apps/gateway/run-control.ts'
import { closeRun,createRun,dispatch,readReceipt,recoveryWorker } from '../../apps/gateway/agent-recovery.ts'
import { chatService,registerUsage,type Turn } from '../../apps/gateway/chat-service.ts'
import { imageApi } from '../../apps/gateway/image-api.ts'
import { memoryStore,digest } from '../../apps/gateway/memory-store.ts'
import { createStore,type Store,type Binding } from '../../apps/gateway/store.ts'
import { readAgentPolicy } from '../../apps/gateway/agent-settings-runtime.ts'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { localTasks } from './task-local-db.ts'
import { teamTasks } from './team-task-db.ts'
import { RecoveryStatus,RunStage } from '../../packages/contracts/agent-recovery.ts'

assert.ok(process.argv.includes('--isolated') && (process.argv.includes('--agent-team') || process.argv.includes('--agent-budget')))
const stores=[createStore(10),createStore(20)]
type Account={store:Store;binding:Binding}
async function account(store:Store) {
  const binding=await store.current()
  assert.ok(binding)
  await store.transaction(binding,async db=>{
    const {rows:[row]}=await db.query("SELECT current_setting('pilot.image_runtime_test',true)='isolated' AND current_user='pilot_app' AS ok")
    assert.equal(row.ok,true)
  })
  return {store,binding}
}

async function setup({store,binding}:Account,topic:string,explicit=true,
  limits?:{sessionId:string;eventId:string;maxSteps:number;disableOtherRetries?:boolean}) {
  const sessionId=limits?.sessionId??randomUUID(),eventId=limits?.eventId??randomUUID(),marker=randomUUID()
  const text=explicit?'多智能体协作：'+topic:topic
  const input={sessionId,eventId,text}
  const eventKey=digest('chat',sessionId,eventId)
  const turn:Turn={text,eventKey,sessionKey:digest('chat',sessionId),binding,refs:[],omitHistory:true,recoveryVersion:3,
    source:{sessionId,sourceMessageId:eventId,outputIndex:1}}
  turn.lease=await store.transaction(binding,async db=>{
    const memory=memoryStore(db,binding.employeeId,randomUUID())
    await memory.lock()
    assert.ok(await memory.claim(turn))
    if(limits) turn.policy={...await readAgentPolicy(db),maxSteps:limits.maxSteps,
      ...limits.disableOtherRetries?{maxCorrections:0,readRetries:0}:{}}
    return createRun(db,turn,marker,input)
  })
  const read=()=>store.transaction(binding,db=>readReceipt(db,binding,marker))
  const usage=()=>store.transaction(binding,async db=>(await db.query(`SELECT template_version,status_code FROM app.chat_usage
    WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[binding.employeeId,eventKey])).rows.map(r=>[r.template_version,r.status_code]))
  const expire=()=>store.transaction(binding,async db=>assert.equal((await db.query(`UPDATE app.agent_run SET lease_until=clock_timestamp()-interval '2 seconds'
    WHERE employee_id=$1 AND marker=$2 AND stage_code IN (10,20)`,[binding.employeeId,marker])).rowCount,1))
  function worker(request:typeof fetch) {
    const images=imageApi(store,()=>assert.fail('协作不能生图'))
    const service=chatService(store,'synthetic-only',images,request)
    const w=recoveryWorker(store,service.respond,async(m,prior)=>m===marker && !prior ? input:null)
    w.close()
    return w
  }
  return {turn,eventKey,input,marker,worker,read,expire,usage}
}

function reply(answer:unknown) {
  return envelope({answer})
}

function checked(decision:string|undefined,count:number,first='ok',answer='') {
  if(!decision) return envelope({
    ok:Array.from({length:count},(_,i)=>i+1).filter(n=>n>1 || first==='ok'),
    fixed:first==='fixed'?[1]:[],unknown:[],conflict:[],answer,
  })
  return envelope({decision,...Object.fromEntries(Array.from({length:count},(_,i)=>['c'+(i+1),i?'ok':first])),answer})
}

function envelope(payload:object) {
  return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(payload)},finish_reason:'stop'}],
    usage:{prompt_tokens:10,completion_tokens:4}})
}

async function briefs(owner:Account,other:Account) {
  const {store,binding}=owner
  for(const mode of ['normal','restart','changed','cancel']) {
    const question='给松林书社制定读书会方案和风险应对'
    const job=await setup(owner,question)
    const constraints=briefConstraints(question)
    let active=0,peak=0
    const requests:string[]=[]
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      const index=requests.push(String(init?.body))
      assert.equal(body.tools,undefined)
      assert.equal(body.messages.length,2)
      const prompt=JSON.parse(body.messages[1].content)
      if(index===4) {
        assert.deepEqual(prompt,{question,names:constraints.names,numbered:constraints.clauses.map((c,i)=>[i+1,c]),draft:'合成终稿'})
        return checked('pass',constraints.clauses.length)
      }
      if(index===3) {
        assert.deepEqual(prompt,{question,constraints,plan:'合成策划',risks:'合成风险'})
        return reply('合成终稿')
      }
      assert.deepEqual(prompt,{question,constraints})
      peak=Math.max(peak,++active)
      await setImmediate()
      active--
      if(index===1 && mode==='cancel') {
        assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Cancelled)))
        first.cancel(job.marker)
      }
      return reply(index===1?'合成策划':'合成风险')
    }
    const first=job.worker(request)
    if(mode==='normal') assert.equal(await first.run(job.turn),'合成终稿')
    else if(mode==='cancel') {
      await assert.rejects(first.run(job.turn))
      assert.equal((await job.read())?.reply,'本轮已取消。')
      assert.equal(requests.length,2)
      assert.deepEqual(await job.usage(),[[26,20],[27,20]])
      continue
    } else {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===50 && event.operationCode===190 && event.phaseCode===20) throw Error('模拟进程中断')
      }),/模拟进程中断/u)
      assert.deepEqual(await job.usage(),[[26,20],[27,20]])
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Working)
      if(mode==='changed') job.input.text='原消息改写'
      await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
      if(mode==='changed') {
        assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
        assert.equal(requests.length,2)
        continue
      }
    }
    assert.equal(peak,2)
    assert.equal(requests.length,4)
    assert.equal((await job.read())?.reply,'合成终稿')
    assert.deepEqual(await job.usage(),[[26,20],[27,20],[28,20],[30,20]])
    assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
  }
  for(const text of ['客户姓名清单：测试甲、测试甲、测试乙，查重','客户清单：合成甲，合成乙，合成甲，查重并制表',
    '请帮我汇总订单\n客户A 5盒，客户B 9盒，按数量降序，生成表格','请帮我查重并统计下面的清单：\n“甲”12盒\n“乙”8盒']) {
    const rejected=await setup(owner,text)
    const answer=await rejected.worker(async()=>assert.fail('不能降级外发原文')).run(rejected.turn)
    assert.match(answer,/清单/u)
    assert.deepEqual(await rejected.usage(),[])
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,rejected.marker,RunStage.Delivered)))
  }
  const limited=await setup(owner,'只允许调用一次模型，请给林间书社读书会方案和风险应对，写出林间书社全名。')
  const conflict=await limited.worker(async()=>assert.fail('协作与调用限制冲突时不能外发')).run(limited.turn)
  assert.match(conflict,/调用限制冲突/u)
  assert.deepEqual(await limited.usage(),[])
  assert.ok(await store.transaction(binding,db=>closeRun(db,binding,limited.marker,RunStage.Delivered)))
  const blocked=await setup(owner,'写一份 Markdown 讲义，说明 ![封面](封面.png) 的用法')
  const message=await blocked.worker(async()=>assert.fail('拒绝后不可发送')).run(blocked.turn)
  assert.match(message,/请去掉/u)
  assert.deepEqual(await blocked.usage(),[])
  assert.ok(await store.transaction(binding,db=>closeRun(db,binding,blocked.marker,RunStage.Delivered)))
  const job=await setup(owner,'为读书会拟定一份计划')
  await store.transaction(binding,async db=>{
    for(const n of [1,2]) assert.ok(await registerUsage(db,binding.employeeId,job.eventKey,n+25,n))
    await dispatch(db,job.turn,1)
  })
  await job.expire()
  await job.worker(async()=>assert.fail('已登记不重放')).tick()
  assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
  assert.deepEqual(await job.usage(),[[26,30],[27,30]])
  console.info('PASS 方案和风险并行，汇合时仅交接本人草稿，取消、改写、双路恢复及整批过期均无补发')
}

async function assignments(a:Account,b:Account) {
  const topics=['草拟邀约','确定场地','设计流程','说明风险','制定应急预案']
  const instruction=(shared:string,count:number)=>['并行分工：'+shared,
    ...topics.slice(0,count).map((topic,i)=>(i+1)+'. '+topic)].join('\n')
  for(const mode of ['normal','restart','editorRestart','failure','cancel','changed','budget','malformed']) {
    const ids={sessionId:randomUUID(),eventId:randomUUID()}
    await Promise.all([a,b].map(async(owner,i)=>{
      const {binding,store}=owner,other=i?a:b
      const count=mode==='normal'?i+2:mode==='restart' && !i?4:5
      const name=i?'松涛书社':'星河书社'
      const question=instruction(name,mode==='malformed'?1:count)
      const job=await setup(owner,question,true,{...ids,maxSteps:mode==='budget'?6:7})
      const constraints=briefConstraints(question)
      const parts=topics.slice(0,count).map(topic=>name+topic+'草稿')
      const draft=name+'合成终稿'
      const requests:string[]=[]
      let active=0,peak=0
      const request:typeof fetch=async(_,init)=>{
        const body=JSON.parse(String(init?.body))
        const index=requests.push(body.messages[1].content)-1
        assert.equal(body.tools,undefined)
        assert.equal(body.tool_choice,'none')
        assert.equal(body.messages.length,2)
        const prompt=JSON.parse(requests[index])
        if(index===count+1) {
          assert.deepEqual(prompt,{question,names:[],numbered:constraints.clauses.map((c,j)=>[j+1,c]),draft})
          return checked('pass',constraints.clauses.length)
        }
        if(index===count) {
          assert.deepEqual(prompt,{question,constraints,parts})
          return reply(draft)
        }
        const own=name+'\n'+topics[index]
        assert.deepEqual(prompt,{question:own,constraints:briefConstraints(own)})
        peak=Math.max(peak,++active)
        // 故意让后发分支先返回。综合与计量必须仍按原顺序。
        for(let n=0;n<count-index;n++) await setImmediate()
        active--
        if(mode==='failure' && index===1) return envelope({unexpected:true})
        if(mode==='cancel' && index===0) {
          assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Cancelled)))
          worker.cancel(job.marker)
        }
        return reply(parts[index])
      }
      const worker=job.worker(request)
      if(mode==='failure' || mode==='cancel') {
        await assert.rejects(worker.run(job.turn))
        await job.worker(request).tick()
        assert.equal(requests.length,3)
        assert.deepEqual(await job.usage(),[[26,20],[26,mode==='failure'?30:20],[26,20]])
        assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
        return
      }
      if(mode==='budget' || mode==='malformed') {
        assert.match(await worker.run(job.turn),mode==='budget'?/上限/u:/连续编号/u)
        assert.equal(requests.length,0)
        assert.deepEqual(await job.usage(),[])
      } else {
        if(mode==='normal') assert.equal(await worker.run(job.turn),draft)
        else {
          const editor=mode==='editorRestart'
          await assert.rejects(worker.run(job.turn,event=>{
            if(event.kindCode===50 && event.phaseCode===20 && event.operationCode===(editor?360:310))
              throw Error('模拟分工断点')
          }),/模拟分工断点/u)
          assert.equal(requests.length,editor?6:3)
          if(mode==='changed') job.input.text='原消息已修改'
          await job.expire()
          await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
          if(mode==='changed') {
            assert.equal(requests.length,3)
            assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
            return
          }
        }
        assert.equal(peak,Math.min(3,count))
        assert.equal(requests.length,count+2)
        const receipt=await job.read()
        assert.equal(receipt?.reply,draft)
        assert.deepEqual(receipt?.progress.flatMap(e=>e.kindCode===50 && e.phaseCode===20?[e.operationCode]:[]),
          [250,...[310,320,330,340,350].slice(0,count),360,260,270])
        assert.deepEqual(await job.usage(),[...parts.map(()=>[26,20]),[28,20],[30,20]])
        assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
      }
      assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
    }))
  }
  console.info('PASS 2 至 5 项动态分工，同号双账号隔离，乱序返回、分波限流、断点重启、异常分支及预算拒绝')
}

// 第一条分支返回时故意让另一条还在网络中，证明已独立结算、加密且对另一账号不可见。
async function workflows(a:Account,b:Account) {
  const question='请自主拆解春游策划方案，先选场地，再据此拟定流程，写出松风书社全名。'
  const limits={sessionId:randomUUID(),maxSteps:8}
  const constraints=briefConstraints(question)
  const branchState=({store,binding}:Account,eventKey:string)=>store.transaction(binding,async db=>{
    const {rows}=await db.query(`SELECT step_no,position(convert_to('场地甲','UTF8') in ciphertext)=0 AS sealed
      FROM app.agent_branch WHERE event_key=$1 ORDER BY step_no`,[eventKey])
    return rows.map(row=>[row.step_no,row.sealed])
  })
  const plan={groups:[[1,2],[3,4]],after:[[],[]]}
  const answer='松风书社春游。选择临湖步道，签到后沿步道参观。'
  for(const mode of ['dynamic','automatic','restart','dependent','namedDependency','repair','twice','changed','lost','defer',
    'cycle','redo','redoRestart','feedback','feedbackExhausted','partial','low','invalid']) {
    const job=await setup(a,question,mode!=='automatic',
      {...limits,eventId:randomUUID(),maxSteps:mode==='low'?4:8})
    const requests:Record<string,unknown>[]=[]
    const attempts=[0,0,0]
    let reviews=0,edits=0
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      assert.equal(body.tools,undefined)
      const data=JSON.parse(body.messages[1].content)
      requests.push(data)
      if(requests.length===1) {
        assert.deepEqual(data,{numbered:constraints.clauses.map((clause,i)=>[i+1,clause]),limit:4})
        if(mode==='invalid') return envelope({...plan,after:[[2],[1]]})
        if(mode==='namedDependency') return envelope({...plan,after:[[],['T1']]})
        return envelope(mode==='dependent'?{...plan,after:[[],[1]]}:plan)
      }
      if(data.id) {
        const id=data.id
        attempts[id]++
        if(id===1) {
          assert.equal(data.question,constraints.clauses.slice(0,2).join('\n'))
          assert.deepEqual(data.inputs,[])
          if(mode==='cycle') return envelope({needs:2})
          return reply('场地甲')
        }
        assert.equal(data.question,constraints.clauses.slice(2).join('\n'))
        if(mode==='partial') {
          for(let n=0;n<150;n++) {
            if((await branchState(a,job.eventKey)).length) break
            await setImmediate()
          }
          assert.deepEqual(await branchState(a,job.eventKey),[[2,true]])
          assert.deepEqual(await branchState(b,job.eventKey),[])
          assert.deepEqual(await job.usage(),[[34,20],[26,20],[26,10]])
        }
        if(mode==='lost') throw Error('模拟断线')
        if(mode==='twice' || attempts[2]===1 && ['repair','changed'].includes(mode))
          return envelope({other:'格式错'})
        if((mode==='defer' || mode==='cycle') && attempts[2]===1) return envelope({needs:1})
        if(mode==='dependent' || mode==='namedDependency' || mode==='defer') assert.deepEqual(data.inputs,[{id:1,draft:'场地甲'}])
        else assert.deepEqual(data.inputs,[])
        return reply(attempts[2]===1?'草稿乙':'纠正稿乙')
      }
      if(data.parts) {
        edits++
        assert.deepEqual(data.parts,['场地甲',attempts[2]===1?'草稿乙':'纠正稿乙'])
        if(mode==='feedbackExhausted' || mode==='feedback' && edits===1) return reply('未保留用户指定专名')
        if(mode==='feedback' && edits===2) assert.match(body.messages[0].content,/指定名称/u)
        return reply(answer)
      }
      assert.ok(data.numbered && data.draft)
      reviews++
      return mode.startsWith('redo') && reviews===1?envelope({redo:[3]}):checked('pass',constraints.clauses.length)
    }
    const worker=job.worker(request)
    if(['twice','lost','cycle','invalid'].includes(mode)) {
      await assert.rejects(worker.run(job.turn))
      await job.worker(request).tick()
      assert.equal(requests.length,mode==='invalid'?1:mode==='twice'?4:3)
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
      assert.deepEqual(await branchState(a,job.eventKey),[])
      continue
    }
    if(mode==='low') {
      assert.match(await worker.run(job.turn),/上限/u)
      assert.equal(requests.length,0)
    } else {
      if(['restart','repair','changed','redoRestart'].includes(mode)) {
        const code=mode==='restart'?310:mode==='redoRestart'?100:110
        await assert.rejects(worker.run(job.turn,event=>{
          if(event.kindCode===50 && event.operationCode===code && event.phaseCode===20) throw Error('模拟独立断点重启')
        }),/独立断点/u)
        if(mode==='changed') job.input.text='被改写的任务'
        if(mode==='repair') {
          assert.deepEqual(await branchState(a,job.eventKey),[[2,true]])
          assert.deepEqual(await job.usage(),[[34,20],[26,20],[26,30]])
        }
        await job.expire()
        await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
        if(mode==='changed') {
          assert.equal(requests.length,3)
          assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
          assert.deepEqual(await branchState(a,job.eventKey),[])
          continue
        }
      } else await worker.run(job.turn)
      const receipt=await job.read()
      const shown=receipt?.progress.flatMap(e=>e.kindCode===50 && e.operationCode===370?[[e.groupNo,e.after]]:[])
      assert.deepEqual(shown,mode==='defer'?[[1,[]],[2,[]],[2,[1]]]:[[1,[]],[2,mode==='dependent' || mode==='namedDependency'?[1]:[]]])
      if(mode==='feedbackExhausted') assert.match(receipt?.reply??'',/隐藏/u)
      else assert.equal(receipt?.reply,answer,mode)
      assert.equal(attempts[1],1)
      assert.equal(attempts[2],['defer','repair','redo','redoRestart'].includes(mode)?2:1)
      assert.equal(reviews,mode.startsWith('redo') || mode.startsWith('feedback')?2:1)
      assert.equal(edits,reviews)
      assert.equal(requests.length,2+attempts[2]+edits+reviews)
      assert.equal((await job.usage()).length,requests.length)
      assert.equal((await job.usage()).filter(row=>row[1]===30).length,mode==='repair'?1:0)
      assert.equal(await b.store.transaction(b.binding,db=>readReceipt(db,b.binding,job.marker)),undefined)
      assert.deepEqual(await branchState(a,job.eventKey),[])
    }
    assert.ok(await a.store.transaction(a.binding,db=>closeRun(db,a.binding,job.marker,RunStage.Delivered)))
  }
  // 五项显式分工仅剩一次修正机会。纠正失败项后再开第二波，不能把第 4、5 项混进纠错请求。
  const numbered='并行分工：松风书社\n1. 邀约\n2. 场地\n3. 流程\n4. 风险\n5. 应急'
  const tasks=['邀约','场地','流程','风险','应急']
  const assigned=await setup(a,numbered)
  const sent:string[]=[]
  const mock:typeof fetch=async(_,init)=>{
    const body=JSON.parse(String(init?.body))
    const data=JSON.parse(body.messages[1].content)
    if(data.draft) return checked('pass',briefConstraints(numbered).clauses.length)
    if(data.parts) {
      assert.deepEqual(data.parts,tasks)
      return reply(answer)
    }
    const item=data.question.split('\n')[1]
    sent.push(item)
    if(item==='场地' && sent.length===2) return envelope({wrong:'格式'})
    if(item==='场地') assert.match(body.messages[0].content,/上次返回格式/u)
    return reply(item)
  }
  await assert.rejects(assigned.worker(mock).run(assigned.turn,event=>{
    if(event.kindCode===50 && event.operationCode===110) throw Error('模拟纠错前重启')
  }),/纠错前/u)
  assert.deepEqual(await branchState(a,assigned.eventKey),[[1,true],[3,true]])
  assert.deepEqual(sent,tasks.slice(0,3))
  await assigned.expire()
  await assigned.worker(mock).tick()
  assert.deepEqual(sent,['邀约','场地','流程','场地','风险','应急'])
  assert.deepEqual(await assigned.usage(),[[26,20],[26,30],[26,20],[26,20],[26,20],[26,20],[28,20],[30,20]])
  assert.equal((await assigned.read())?.reply,answer)
  assert.ok(await a.store.transaction(a.binding,db=>closeRun(db,a.binding,assigned.marker,RunStage.Delivered)))
  console.info('PASS 规划、依赖变更、局部重做、实时密文、改写停发、终审反馈、双进程断点和分支回执丢失')
}

const serviceFailure=()=>Response.json({error:{type:'internal_error',message:'temporary'}},{status:500})
/** 规划、分支、合稿和终审各拒绝一次，在合稿补做前重启；旧回执与等待时间不能丢失。 */
async function retryChain(owner:Account) {
  const question='请自主拆解春游策划方案，先选场地，再据此拟定签到流程，复核应急安排。'
  const job=await setup(owner,question,false,{sessionId:randomUUID(),eventId:randomUUID(),maxSteps:9})
  const seen:string[]=[]
  const answer='春游在室内签到，雨天不换场。'
  const request:typeof fetch=async(_,init)=>{
    const data=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    const name=data.limit?'plan':data.parts?'edit':data.draft?'review':String(data.id)
    const reject=name!=='2' && !seen.includes(name)
    seen.push(name)
    if(reject) return serviceFailure()
    if(name==='plan') return envelope({groups:[[1,2],[3,4]],after:[[],['T1']]})
    if(name==='1') return reply('室内场地')
    if(name==='2') {
      assert.deepEqual(data.inputs,[{id:1,draft:'室内场地'}])
      return reply('入口签到')
    }
    if(name==='edit') {
      assert.deepEqual(data.parts,['室内场地','入口签到'])
      return reply(answer)
    }
    assert.equal(data.draft,answer)
    return checked('pass',4)
  }
  await assert.rejects(job.worker(request).run(job.turn,e=>{
    if(e.kindCode===50 && e.operationCode===390 && seen.at(-1)==='edit') throw Error('合稿前重启')
  }),/合稿前重启/u)
  const {rows:[saved]}=await owner.store.transaction(owner.binding,db=>db.query(
    'SELECT step_no,budget_ms FROM app.agent_run WHERE marker=$1',[job.marker]))
  assert.equal(saved.step_no,7)
  assert.ok(saved.budget_ms<=job.turn.policy!.budgetMs-3000)
  await job.expire()
  await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
  assert.deepEqual(seen,['plan','plan','1','1','2','edit','edit','review','review'])
  assert.deepEqual(await job.usage(),[[34,30],[34,20],[26,30],[26,20],[26,20],[28,30],[28,20],[30,30],[30,20]])
  assert.equal((await job.read())?.reply,answer)
  assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
  console.info('PASS 四个不同环节分别失败，合稿前冷恢复，分支和等待预算按实际尝试保留')
}


const retryOperation:number=390

// 失败和补做分别计量。拒绝回执没有返回用量，不得把缺失值写成零或挪用补做的用量。
async function verifyAttempts({store,binding}:Account,eventKey:string,expected:number[][]) {
  const {rows}=await store.transaction(binding,db=>db.query(
    `SELECT step_no,template_version,status_code,input_tokens,output_tokens,cost FROM app.chat_usage
      WHERE employee_id=$1 AND event_key=$2 ORDER BY step_no`,[binding.employeeId,eventKey]))
  assert.deepEqual(rows.map(row=>[row.step_no,row.template_version,row.status_code,row.input_tokens,row.output_tokens,row.cost]),
    expected.map(([template,status],i)=>[i+1,template,status,status===20?10:null,status===20?4:null,null]))
}

/** 动态任务中第 2、3 项依赖第 1 项。显式分工则允许三项并发。按材料识别重试对象，不能只比较总请求数。 */
async function retryBranches(owner:Account,other:Account) {
  const {store,binding}=owner
  const topics=['确定场地','签到流程','雨天预案']
  const parts=['场地甲','签到乙','预案丙']
  const answer='松林书社在室内签到，雨天保持原场地。'
  for(const mode of ['assigned','restart','twoFailed','changed','cancel','budget','twice','disconnect',
    'timeout','unknown500','missingReply','mixed']) {
    const explicit=mode==='assigned'
    const question=explicit?['并行分工：松林书社',...topics.map((t,i)=>(i+1)+'. '+t)].join('\n'):
      '请自主拆解春游策划方案，先选场地，再据此拟定签到流程，最后据此编写雨天预案。'
    const job=await setup(owner,question,explicit,{sessionId:randomUUID(),eventId:randomUUID(),
      maxSteps:mode==='budget'?6:8,disableOtherRetries:true})
    const constraints=briefConstraints(question)
    const calls:number[]=[]
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      const data=JSON.parse(body.messages[1].content)
      assert.equal(body.tools,undefined)
      if(data.limit) {
        calls.push(34)
        return envelope({groups:[[1,2],[3],[4]],after:[[],['T1'],['T1']]})
      }
      if(data.parts) {
        calls.push(28)
        assert.deepEqual(data.parts,parts)
        return reply(answer)
      }
      if(data.draft) {
        calls.push(30)
        assert.equal(data.draft,answer)
        return checked('pass',constraints.clauses.length)
      }
      const id=explicit?topics.indexOf(data.question.split('\n')[1])+1:data.id
      calls.push(id)
      assert.ok([1,2,3].includes(id))
      if(!explicit) assert.deepEqual(data.inputs,id===1?[]:[{id:1,draft:parts[0]}])
      if(id===3 && mode==='mixed') throw Error('同批另一分支断线')
      const first=calls.filter(n=>n===id).length===1
      if(id===2 && (first || mode==='twice') || id===3 && first && mode==='twoFailed') {
        if(mode==='disconnect') throw Error('提交后断线')
        if(mode==='timeout') throw new DOMException('超时','TimeoutError')
        if(mode==='unknown500') return new Response('服务器异常',{status:500})
        if(mode==='missingReply') return Response.json({choices:[]})
        return serviceFailure()
      }
      assert.doesNotMatch(body.messages[0].content,/上次返回格式/u)
      return reply(parts[id-1])
    }
    const first=job.worker(request)
    const original=explicit?[1,2,3]:[34,1,2,3]
    const both=mode==='twoFailed'
    const settled=[...explicit?[]:[[34,20]],[26,20],[26,30],[26,both?30:20]]
    if(['restart','changed','cancel','twoFailed'].includes(mode)) {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===50 && event.operationCode===retryOperation && event.phaseCode===20)
          throw Error('模拟分支重试前退出')
      }),/分支重试前退出/u)
      assert.deepEqual(calls,original)
      assert.deepEqual(await job.usage(),settled)
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Working)
      const saved=({store,binding}:Account)=>store.transaction(binding,async db=>
        (await db.query(`SELECT step_no,position(convert_to('场地甲','UTF8') in ciphertext)=0 AS sealed
          FROM app.agent_branch WHERE event_key=$1 ORDER BY step_no`,[job.eventKey])).rows.map(row=>[row.step_no,row.sealed]))
      assert.deepEqual(await saved(owner),both?[[2,true]]:[[2,true],[4,true]])
      assert.deepEqual(await saved(other),[])
      if(mode==='changed') job.input.text='已修改的原始问题'
      if(mode==='cancel') assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Cancelled)))
      else await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
      if(mode==='changed' || mode==='cancel') {
        assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
        assert.deepEqual(calls,original)
        assert.deepEqual(await job.usage(),settled)
        assert.deepEqual(await saved(owner),[])
        continue
      }
    } else if(explicit) assert.equal(await first.run(job.turn),answer)
    else {
      await assert.rejects(first.run(job.turn))
      await job.worker(request).tick()
      assert.deepEqual(calls,mode==='twice'?[...original,2]:original,mode)
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped,mode)
      assert.deepEqual(await job.usage(),mode==='twice'?[...settled,[26,30]]:
        mode==='mixed'?[[34,20],[26,20],[26,30],[26,30]]:settled,mode)
      continue
    }
    const repeated=both?[2,3]:[2]
    assert.deepEqual(calls,[...original,...repeated,28,30],mode)
    await verifyAttempts(owner,job.eventKey,[...settled,...repeated.map(()=>[26,20]),[28,20],[30,20]])
    const receipt=await job.read()
    assert.equal(receipt?.reply,answer)
    assert.deepEqual(receipt?.progress.flatMap(e=>e.kindCode===50 && e.phaseCode===30?[e.operationCode]:[]),
      repeated.map(id=>300+id*10))
    assert.ok(receipt?.progress.some(e=>e.kindCode===50 && e.operationCode===retryOperation && e.phaseCode===20))
    assert.ok(!receipt?.progress.some(e=>e.kindCode===50 && [110,120].includes(e.operationCode)))
    assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
  }
  console.info('PASS 动态和显式分工仅补做确认失败项，双路重启、原序合稿、取消、超限与未知结果均按原步骤核对')
}

/** 两路普通协作中逐个注入失败。合稿或终审失败后不得重新拟稿。 */
async function retryRoles(owner:Account) {
  const question='请为松林书社拟定活动方案和风险应对。'
  const answer='松林书社在室内签到，雨天保持原场地。'
  for(const failed of [26,27,28,30]) {
    const job=await setup(owner,question,true,{sessionId:randomUUID(),eventId:randomUUID(),maxSteps:5})
    const calls:number[]=[]
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      const prompt=JSON.parse(body.messages[1].content)
      const role=prompt.draft?30:prompt.plan?28:body.messages[0].content.includes('独立风险评估')?27:26
      calls.push(role)
      if(role===28) assert.deepEqual([prompt.plan,prompt.risks],['原方案','原风险'])
      if(role===30) assert.equal(prompt.draft,answer)
      if(role===failed && calls.indexOf(role)===calls.length-1) return serviceFailure()
      return role===30?checked('pass',briefConstraints(question).clauses.length):
        reply(role===26?'原方案':role===27?'原风险':answer)
    }
    assert.equal(await job.worker(request).run(job.turn),answer)
    const expected=[26,27,28,30]
    expected.splice(Math.max(2,expected.indexOf(failed)+1),0,failed)
    assert.deepEqual(calls,expected)
    await verifyAttempts(owner,job.eventKey,expected.map((role,i)=>[role,i===expected.indexOf(failed)?30:20]))
    assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
  }
  console.info('PASS 普通协作分别只补做起草、风险、合稿或终审，原有成功回执与计量保留')
}

async function autonomous(owner:Account,other:Account) {
  for(const message of ['请帮我核对客户名单：合成甲、合成乙、合成甲，查重',
    '请帮我核对客户名单 合成甲、合成乙、合成甲，查重','员工甲12盒，员工乙7盒，查重','员工名单 合成甲 合成乙']) {
    const roster=await setup(owner,message,false)
    let requests=0
    const reply=await roster.worker(async()=>{ requests++;assert.fail('无前缀也不应发送名单') }).run(roster.turn)
    assert.match(reply,/没有外发/u)
    assert.equal(requests,0)
    assert.deepEqual(await roster.usage(),[])
    assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,roster.marker,RunStage.Delivered)))
  }
  const question='星河书屋想举办读书分享会，场地紧张且志愿者有限，请制定一份实施计划，说明怎样安排更稳妥，写出星河书屋全名。'
  for(const mode of ['single','review','parallel','bad','restart','changed','handoff','invalid','clarify','unsafe','conflict','singleRestart','changedFinal']) {
    const text=mode==='parallel'?'为青松书社策划一场读书分享会，分为方案和风险应对两节，写出青松书社全名。':question
    const job=await setup(owner,text,false)
    const constraints=briefConstraints(text)
    const direct=mode==='single' || mode==='singleRestart'
    const messages:string[]=[]
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      const index=messages.push(body.messages[1].content)
      assert.equal(body.messages.length,2)
      assert.equal(body.tool_choice,'none')
      assert.equal(body.tools,undefined)
      const payload=JSON.parse(messages[index-1])
      if(index===(direct?2:4)) {
        assert.deepEqual(payload,{question:text,names:constraints.names,numbered:constraints.clauses.map((c,i)=>[i+1,c]),draft:direct?'提案':'最终方案'})
        const count=constraints.clauses.length
        if(mode==='invalid') return checked('pass',0)
        if(mode==='clarify') return checked('clarify',count,'conflict')
        if(mode==='unsafe') return checked('pass',count)
        if(mode==='conflict') return checked('repair',count,'fixed','星河书屋阅读与文化发展中心')
        return checked('repair',count,'fixed',constraints.names[0]+'活动方案')
      }
      assert.deepEqual(payload,index===3?{question:text,constraints,plan:'提案',risks:'风险'}:{question:text,constraints})
      if(index===1 && mode!=='parallel') {
        const payload=mode==='bad'?{mode:'grant',answer:'额外权限'}:{mode:direct?'single':'review',answer:'提案'}
        return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(payload)},finish_reason:'stop'}],
          usage:{prompt_tokens:12,completion_tokens:9}})
      }
      return reply(['提案','风险','最终方案'][index-1])
    }
    const first=job.worker(request)
    if(mode==='bad') {
      await assert.rejects(first.run(job.turn))
      await job.worker(request).tick()
      assert.equal(messages.length,1)
      assert.deepEqual(await job.usage(),[[29,30]])
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
      continue
    }
    if(mode==='invalid') {
      await assert.rejects(first.run(job.turn))
      await job.worker(request).tick()
      assert.equal(messages.length,4)
      assert.deepEqual(await job.usage(),[[29,20],[27,20],[28,20],[30,30]])
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
      assert.doesNotMatch((await job.read())?.reply??'',/最终方案|提案/u)
      continue
    }
    if(['restart','changed','handoff','changedFinal','singleRestart'].includes(mode)) {
      const code=mode==='handoff'||mode==='changedFinal'?210:mode==='restart'?200:220
      await assert.rejects(first.run(job.turn,e=>{
        if(e.kindCode===50 && e.operationCode===code && e.phaseCode===20) throw Error('模拟决策后中断')
      }),/模拟决策后中断/u)
      if(mode==='changed' || mode==='changedFinal') job.input.text='已经替换'
      await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
      if(mode==='changed' || mode==='changedFinal') {
        assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
        assert.equal(messages.length,mode==='changedFinal'?3:1)
        continue
      }
    } else await first.run(job.turn)
    const chain=mode==='parallel'?[26,27,28,30]:direct?[29,30]:[29,27,28,30]
    assert.equal(messages.length,chain.length)
    assert.deepEqual(await job.usage(),chain.map(n=>[n,20]))
    const own=await job.read()
    assert.ok(own)
    const withheld=['unsafe','conflict','clarify'].includes(mode)
    if(withheld) {
      assert.doesNotMatch(own.reply,/提案|最终方案|文化发展中心/u)
      assert.match(own.reply,/确认|核实/u)
    } else assert.equal(own.reply,constraints.names[0]+'活动方案')
    assert.equal(own.progress.filter(e=>e.kindCode===50 && e.operationCode===250).length,1)
    assert.deepEqual(own.progress.slice(-2),[260,withheld?290:280].map(operationCode=>({kindCode:50,operationCode,phaseCode:20})))
    assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
    assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
  }
  console.info('PASS 两步与四步校验、逐条修正和本地拒绝，校验前双进程接管、改写停发、异常不交付草稿')
}

// 同号双账号并发，首稿和复核都只能看到各自的约束。一步预算不能回落未经复核的聊天。
async function limitsAndIsolation(a:Account,b:Account) {
  for(const maxSteps of [1,2,3]) {
    const limits={sessionId:randomUUID(),eventId:randomUUID(),maxSteps}
    await Promise.all([a,b].map(async(owner,i)=>{
      const name=i?'远帆书屋':'青竹书社'
      const question='为'+name+'策划读书会方案和风险应对，写出'+name+'全名。'
      const constraints=briefConstraints(question)
      const job=await setup(owner,question,false,limits)
      const draft=name+'活动安排与风险应对'
      let calls=0
      const output=await job.worker(async(_,init)=>{
        const body=JSON.parse(String(init?.body))
        const data=JSON.parse(body.messages[1].content)
        calls++
        assert.deepEqual(data,calls===1?{question,constraints}:{question,names:constraints.names,numbered:constraints.clauses.map((c,i)=>[i+1,c]),draft})
        return calls===1 ? envelope({mode:'review',answer:draft}):checked('pass',constraints.clauses.length)
      }).run(job.turn)
      if(maxSteps===1) assert.match(output,/上限/u)
      else assert.equal(output,draft)
      assert.equal(calls,maxSteps===1?0:2)
      assert.deepEqual(await job.usage(),calls?[[29,20],[30,20]]:[])
      const other=i?a:b
      assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
      assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
    }))
  }
  console.info('PASS 同号并发文字角色、原话约束和校验回执双向隔离，预算一至三次不绕过校验')
}

async function numericDelivery(a:Account,b:Account) {
  const question='请制定讲座方案并列出风险应对，预算上限500元，列出三项开支和合计。'
  const count=briefConstraints(question).clauses.length
  for(const mode of ['pass','repair','correct']) {
    const job=await setup(a,question)
    let calls=0
    const good='主持人导入讲题，来宾分享后组织提问。设备故障时使用印刷讲义。'
    const draft='印刷100元，茶水200元，租用设备150元，合计449元。'
    const output=await job.worker(async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      calls++
      if(calls<=3) return reply(calls===3?draft:'建议')
      const data=JSON.parse(body.messages[1].content)
      assert.match(data.localCheck.join(' '),/合计/u)
      if(mode==='pass') return checked(undefined,count)
      return checked(undefined,count,'fixed',mode==='correct'?good:draft.replace('449','451'))
    }).run(job.turn)
    assert.equal(calls,4)
    const receipt=await job.read()
    assert.equal(receipt?.reply,output)
    if(mode==='correct') {
      assert.ok(output.startsWith(good))
      assert.match(output,/建议开支.*合计450元.*结余50元/u)
    }
    else {
      assert.match(output,/一致性检查/u)
      assert.doesNotMatch(output,/印刷|茶水|449|451/u)
    }
    assert.deepEqual(receipt?.progress.at(-1),{kindCode:50,operationCode:mode==='correct'?280:290,phaseCode:20})
    assert.equal(await b.store.transaction(b.binding,db=>readReceipt(db,b.binding,job.marker)),undefined)
    assert.ok(await a.store.transaction(a.binding,db=>closeRun(db,a.binding,job.marker,RunStage.Delivered)))
  }
  console.info('PASS 分项合计在复核前后重算，错误通过和错误修订都只给本地提示，正确修订可交付且隔离')
}

// 两人同题、同会话号、同消息号。让首稿一律申请 review，只有可独立核算的单类任务直接交终审。
async function calculatedBriefs(a:Account,b:Account) {
  const budget='为溪泉书社拟定讲座方案并列出风险应对，预算上限为700元，列出三项开支和合计。'
  const schedule='为溪泉书社制定读书会实施计划。共四十名读者参加，每间教室有20个座位，两间教室必须错时使用，主持人上午九点到十二点，每场60分钟，换场至少10分钟。请给出具体排班。'
  const incomplete=schedule.replace('换场至少10分钟。请给出具体排班','换场时间待定。请说明取舍')
  const pair=[29,30],parallel=[26,27,28,30]
  for(const [question,mode,chain] of [
    [budget,'restart',pair],[schedule,'normal',pair],[budget,'manual',parallel],[budget,'manualLimited',[]],
    [budget+schedule,'mixed',parallel],[budget+'请从读者和主办方的视角分别评估。','perspectives',parallel],
    [incomplete,'incomplete',[29,27,28,30]],[budget,'invalid',pair],[schedule,'reject',pair],
  ] as const) {
    const limits={sessionId:randomUUID(),eventId:randomUUID(),maxSteps:mode==='manualLimited'?3:4}
    const count=briefConstraints(question).clauses.length
    await Promise.all([a,b].map(async(owner,i)=>{
      const other=i?a:b
      const job=await setup(owner,question,mode==='manual'||mode==='manualLimited',limits)
      const draft=(i?'南柳组':'北松组')+(mode==='incomplete'?'需先确定换场时间，再核对总时长。':'签到后入场听讲，设备异常时改用讲义。')
      let calls=0
      const request:typeof fetch=async(_,init)=>{
        const body=JSON.parse(String(init?.body))
        const data=JSON.parse(body.messages[1].content)
        const template=chain[calls++]
        assert.equal(body.tool_choice,'none')
        assert.equal(body.tools,undefined)
        assert.ok(!String(init?.body).includes(i?'北松组':'南柳组'))
        if(template===29 && chain===pair) {
          assert.ok(data.assignment && data.subject.join('').includes('溪泉书社'))
          assert.ok(!('question' in data) && !('facts' in data))
          assert.doesNotMatch(body.messages[1].content,/700元|20个座位|60分钟/u)
        } else {
          assert.equal(data.question,question)
          assert.equal(typeof data.facts==='string',mode!=='incomplete')
        }
        if(template===29) return envelope({mode:'review',answer:draft})
        if(template!==30) return reply(draft)
        assert.equal(data.draft,draft)
        if(mode==='invalid') return checked(undefined,0)
        if(mode==='reject') return checked(undefined,count,'fixed','主张追加3场。')
        return checked(mode==='incomplete'?'pass':undefined,count)
      }
      const worker=job.worker(request)
      if(mode==='restart') {
        await assert.rejects(worker.run(job.turn,e=>{
          if(e.kindCode===50 && e.operationCode===220 && e.phaseCode===20) throw Error('模拟首稿落库后中断')
        }),/模拟首稿落库后中断/u)
        assert.deepEqual(await job.usage(),[[29,20]])
        await job.expire()
        await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
      } else if(mode==='invalid') {
        await assert.rejects(worker.run(job.turn))
        await job.worker(async()=>assert.fail('终审协议错误不重发')).tick()
      } else await worker.run(job.turn)
      assert.equal(calls,chain.length,mode)
      assert.deepEqual(await job.usage(),chain.map(n=>[n,n===30 && mode==='invalid'?30:20]))
      assert.equal(await other.store.transaction(other.binding,db=>readReceipt(db,other.binding,job.marker)),undefined)
      const receipt=await job.read()
      assert.ok(receipt)
      if(mode==='invalid') {
        assert.equal(receipt.statusCode,RecoveryStatus.Stopped)
        assert.doesNotMatch(receipt.reply,/南柳组|北松组/u)
        return
      }
      if(mode==='manualLimited') assert.match(receipt.reply,/上限/u)
      else if(mode==='reject') {
        assert.match(receipt.reply,/一致性检查/u)
        assert.doesNotMatch(receipt.reply,/追加|南柳组|北松组/u)
      } else {
        assert.ok(receipt.reply.startsWith(draft),mode)
        if(question.includes(budget)) assert.match(receipt.reply,/合计630元.*结余70元/u)
        if(question.includes(schedule)) assert.match(receipt.reply,/总用时130分钟.*余50分钟/u)
      }
      assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
    }))
  }
  console.info('PASS 同号双账号分别核对两步和四步模板、显式限额、首稿恢复及终审失败，稿件与回执双向隔离')
}

async function metered(a:Account,b:Account) {
  const limits={sessionId:randomUUID(),eventId:randomUUID(),maxSteps:2}
  await Promise.all([a,b].map(async(owner,i)=>{
    const question='为青竹书社策划读书会方案和风险应对，写出青竹书社全名。'
    const job=await setup(owner,question,false,limits)
    const draft='青竹书社活动安排与风险应对'
    let calls=0
    const worker=job.worker(async()=>{
      const hit=++calls+i,miss=10-hit
      const response=calls===1 ? envelope({mode:'single',answer:draft}):checked('pass',i?0:briefConstraints(question).clauses.length)
      const usage={prompt_tokens:10,completion_tokens:4,prompt_cache_hit_tokens:hit,prompt_cache_miss_tokens:miss}
      return Response.json({...await response.json(),id:randomUUID(),usage})
    })
    if(i) {
      await assert.rejects(worker.run(job.turn))
      await job.worker(()=>assert.fail('失败校验不能重发')).tick()
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
    } else {
      assert.equal(await worker.run(job.turn),draft)
      assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
    }
    assert.equal(calls,2)
    // 故意不加员工条件。相同消息键下 RLS 必须只暴露本账号两步，失败回执也要保留已知用量。
    const {rows}=await owner.store.transaction(owner.binding,db=>db.query(`SELECT employee_id,status_code,
      cache_hit_tokens,cache_miss_tokens,price_version,estimated_cost::text,cost
      FROM app.chat_usage WHERE event_key=$1 ORDER BY step_no`,[job.eventKey]))
    assert.equal(rows.length,2)
    rows.forEach((row,index)=>{
      const hit=index+1+i,miss=10-hit
      assert.equal(row.employee_id,owner.binding.employeeId)
      assert.equal(row.status_code,i && index ? 30:20)
      assert.equal(row.cache_hit_tokens,hit)
      assert.equal(row.cache_miss_tokens,miss)
      assert.equal(row.cost,null)
      if(new Date(Date.now()+8*3600_000).getUTCFullYear()>2027) {
        assert.equal(row.price_version,null)
        assert.equal(row.estimated_cost,null)
      } else {
        assert.ok([10,20].includes(row.price_version))
        const units=(hit*2+miss*100+4*400)*(row.price_version===10?1:2)
        assert.equal(row.estimated_cost,'0.'+String(units).padStart(8,'0')+'00')
      }
    })
  }))
  console.info('PASS 同消息双账号按步记录命中、未命中与估价，失败也保留计量，实付未知')
}

/** 所有回执来自隔离合成传输，只有工具选择这一跳能访问工具定义。
 * 逐条核对派发材料、原生回执、重新启动后的持久化证据与最终交付。 */
async function measuredBranches(owner:Account,other:Account) {
  const question='请自主规划青禾书社读书会方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'
  const {store,binding}=owner
  for(const mode of ['low','normal','repeatCap','restart','retry','decisionRetry','wrong','correction','amend','exhausted','stale','merge',
    'forcedMerge','branchConflict','branchRestart','branchLimited','dedup','reviewEmpty','reviewRestart','reviewRepeated','reviewLimited',
    'lastRepair','lastRestart','lastRepeat','lastLimited','lastOriginal']) {
    const last=mode.startsWith('last')
    const localized=mode.startsWith('branch')
    const merge=mode==='merge' || mode==='forcedMerge'
    const job=await setup(owner,question,false,{sessionId:randomUUID(),eventId:randomUUID(),
      maxSteps:mode==='low'?4:mode==='reviewLimited' || mode==='lastLimited'?7:localized?mode==='branchLimited'?10:11:mode==='amend' || merge?10:8})
    const calls:string[]=[]
    let people=12
    const request:typeof fetch=async(_,init)=>{
      const body=JSON.parse(String(init?.body))
      const data=JSON.parse(body.messages[1].content)
      if(!data.measure) assert.equal(body.tools,undefined)
      if(data.limit) {
        calls.push('plan')
        assert.ok(data.limit>=3 && data.limit<=5)
        return envelope({groups:[[1,2,3,4,5,6],[7],[8]],after:[[],localized?['T1','T3']:['T1'],[]]})
      }
      const changed=people===18
      const total=changed?'884':'656',balance=changed?'-184':'44'
      const part=changed?'超支，需降低餐费':'费用符合预算'
      const current=question.replace('12人',people+'人')
      const text='青禾书社读书会，入口签到，雨天转室内。'+part+'。'
      if(data.measure) {
        calls.push('tool')
        assert.equal(data.group,1)
        assert.equal(data.measure.people,people)
        assert.equal(body.tool_choice,'auto')
        assert.deepEqual(body.tools.map((tool:{function:{name:string}})=>tool.function.name),['calculate','aggregate_data','compare_data'])
        assert.doesNotMatch(body.messages[1].content,/青禾书社|雨天|签到/u)
        if(mode==='decisionRetry' && calls.length===2) return serviceFailure()
        const name=mode==='wrong'?'generate_image':'calculate'
        return Response.json({choices:[{message:{role:'assistant',content:null,
          tool_calls:[{id:'measure'+people,type:'function',function:{name,arguments:'{}'}}]},finish_reason:'tool_calls'}],
          usage:{prompt_tokens:10,completion_tokens:4}})
      }
      if(data.id===3) {
        calls.push('rain')
        assert.equal(body.messages.length,2)
        assert.equal(data.evidence,undefined)
        assert.deepEqual(data.inputs,[])
        assert.doesNotMatch(body.messages[1].content,/青禾书社|预算|签到|measure/u)
        if(localized && calls.filter(c=>c==='rain').length===1) return reply('雨天按十八人准备签到贴')
        if(localized) assert.match(body.messages[0].content,/参与人数有误/u)
        return reply('雨天转室内')
      }
      assert.equal(data.evidence.total,total)
      assert.equal(data.evidence.balance,balance)
      assert.equal(data.evidence.people,people)
      if(data.id===1) {
        calls.push('cost')
        assert.deepEqual(body.messages.map((msg:{role:string})=>msg.role),['system','user','assistant','tool'])
        assert.equal(body.messages[2].tool_calls[0].id,'measure'+people)
        assert.equal(body.messages[3].tool_call_id,'measure'+people)
        assert.deepEqual(JSON.parse(body.messages[3].content),{value:total,rounded:false})
        if(mode==='correction' && calls.filter(c=>c==='cost').length===1) return reply('合计 655 元')
        return reply(part)
      }
      assert.equal(body.messages.length,2)
      const rain=localized && calls.filter(c=>c==='rain').length===1?'雨天按十八人准备签到贴':'雨天转室内'
      if(data.id===2) {
        calls.push('sign')
        assert.deepEqual(data.inputs,[{id:1,draft:part},...localized?[{id:3,draft:rain}]:[]])
        if(mode==='retry' && calls.filter(c=>c==='sign').length===1) return serviceFailure()
        return reply('入口签到')
      }
      assert.equal(data.question,current)
      if(data.parts) {
        calls.push('edit')
        assert.deepEqual(data.parts,[part,'入口签到',rain])
        if(localized && calls.filter(c=>c==='edit').length===1) return reply(text+'参与人数共18人。')
        if(mode==='dedup') return reply(text+'\n\n餐费 38 元 × 12 人 = 456 元、场地费 200 元。\n按 12 人核算，合计 656 元，预算 700 元，结余 44 元。')
        if(mode==='repeatCap') return reply(text+'总预算为700元，按计划签到。')
        if((merge || last && mode!=='lastOriginal') && calls.filter(c=>c==='edit').length===1) return reply(text+'合计 999 元')
        return reply(text)
      }
      calls.push('review')
      assert.ok(data.draft)
      if(last) {
        const retry=calls.filter(c=>c==='review').length===2
        assert.equal(data.draft,mode==='lastOriginal'?text:text+'合计 999 元')
        assert.equal(body.messages[0].content.includes('总费用有误'),retry)
        assert.doesNotMatch(JSON.stringify(body),/998 元/u)
        if(!retry || mode==='lastRepeat') return checked('repair',8,'fixed',text+'合计 998 元')
        return mode==='lastOriginal'?checked('pass',8):checked('repair',8,'fixed',text)
      }
      if(mode.startsWith('review')) {
        const retry=calls.filter(c=>c==='review').length===2
        assert.equal(body.messages[0].content.includes('上次终审声明修订'),retry)
        assert.equal(data.draft,text)
        if(!retry || mode==='reviewRepeated') return checked('repair',8,'fixed',mode==='reviewEmpty'?'':text)
      }
      if(mode==='dedup') assert.equal(data.draft,text)
      if(calls.filter(c=>c==='review').length===1) {
        if(merge) assert.deepEqual(data.localCheck,['核算结果中的合计与正文不符，请按证据修正。'])
        if(localized) assert.deepEqual(data.localCheck,['原话中的参与人数与正文不符，请按证据修正。'])
        if(mode==='forcedMerge') return envelope({redo:[1,8]})
      }
      return checked('pass',8)
    }
    const first=job.worker(request)
    if(mode==='wrong') {
      await assert.rejects(first.run(job.turn))
      await job.worker(request).tick()
      assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
      assert.deepEqual(calls,['plan','tool'])
      assert.deepEqual(await job.usage(),[[34,20],[26,30]])
      continue
    }
    const amend=mode==='amend',pause=amend || mode==='exhausted'
    if(pause || mode==='restart' || mode==='stale') {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===50 && event.phaseCode===20 && event.operationCode===(pause?310:30)) throw Error('模拟核算完成后退出')
      }),/模拟核算完成后退出/u)
      const saved=({store,binding}:Account)=>store.transaction(binding,async db=>
        (await db.query(`SELECT step_no,position(convert_to('measure12','UTF8') in ciphertext)=0 AS sealed
          FROM app.agent_branch WHERE event_key=$1 ORDER BY step_no`,[job.eventKey])).rows.map(row=>[row.step_no,row.sealed]))
      assert.deepEqual(await saved(other),[])
      assert.deepEqual(await saved(owner),pause?[[2,true],[3,true],[4,true]]:[[2,true]])
      if(pause) {
        if(amend) people=18
        const id=await store.transaction(binding,async db=>(await db.query('SELECT '+runCursorSql+
          ' AS id FROM app.agent_run r WHERE r.event_key=$1',[job.eventKey])).rows[0].id)
        await store.transaction(binding,db=>controlRun(db,binding,randomUUID(),{id,versionNo:1,actionCode:10}))
        const preview=()=>store.transaction(binding,db=>runCenter(db,binding,randomUUID(),{kind:'timeline',cursor:null,monitor:true}))
        const snapshot=await preview()
        assert.ok(isTimeline(snapshot))
        const control=snapshot.list.find(r=>r.monitor?.control?.id===id)?.monitor?.control
        assert.equal(control?.canChangePeople,amend)
        assert.deepEqual(control.revisionCost,{minimum:9,limit:amend?10:8})
        const resume=(change:boolean)=>store.transaction(binding,db=>controlRun(db,binding,randomUUID(),{
          id,versionNo:2,actionCode:20,...change?{amendment:'人数改成18人，预算不变'}:{}}))
        if(!amend) {
          await assert.rejects(resume(true))
          assert.deepEqual(await preview(),snapshot)
        }
        await resume(amend)
      }
      if(mode==='stale') job.input.text=question.replace('12人','18人')
      await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
      if(mode==='stale') {
        assert.equal((await job.read())?.statusCode,RecoveryStatus.Stopped)
        assert.deepEqual(calls,['plan','tool'])
        assert.deepEqual(await saved(owner),[])
        continue
      }
    } else if(mode==='reviewRestart' || mode==='lastRestart') {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===50 && event.phaseCode===20 && event.operationCode===110) throw Error('终审待纠正时中断')
      }),/终审待纠正时中断/u)
      await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
    } else if(mode==='reviewRepeated' || mode==='reviewLimited') {
      await assert.rejects(first.run(job.turn))
      assert.deepEqual(calls,['plan','tool','cost','rain','sign','edit','review',...mode==='reviewRepeated'?['review']:[]])
      assert.equal((await job.read())?.reply,'本轮请求结果待核实，不会自动重发。')
      assert.equal((await job.usage()).length,calls.length)
      continue
    } else if(mode==='branchRestart') {
      await assert.rejects(first.run(job.turn,event=>{
        if(event.kindCode===50 && event.phaseCode===20 && event.operationCode===100) throw Error('模拟定位问题分工后退出')
      }),/模拟定位问题分工后退出/u)
      await job.expire()
      await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
    } else await first.run(job.turn)
    const answer=(await job.read())?.reply
    assert.ok(answer,mode)
    if(mode==='lastLimited' || mode==='lastRepeat') {
      assert.doesNotMatch(answer,/998|999|入口签到/u)
      assert.match(answer,/合计|未通过|核算/u)
      assert.deepEqual(calls,['plan','tool','cost','rain','sign','edit','review',...mode==='lastRepeat'?['review']:[]])
      assert.equal((await job.usage()).length,calls.length)
    } else if(mode==='branchLimited') {
      assert.match(answer,/参与人数/u)
      assert.doesNotMatch(answer,/18人|十八人/u)
      assert.deepEqual(calls,['plan','tool','cost','rain','sign','edit','review'])
    } else if(mode==='low') {
      assert.match(answer,/上限不足|剩余步骤不足/u)
      assert.deepEqual(calls,amend?['plan','tool','cost','rain']:[])
    } else {
      assert.match(answer,amend?/合计 884 元，预算 700 元，超支 184 元/u:/合计 656 元，预算 700 元，结余 44 元/u)
      assert.doesNotMatch(answer,/655 元|999 元/u)
      if(localized) {
        assert.doesNotMatch(answer,/18人|十八人/u)
        assert.deepEqual((await job.read())?.progress.flatMap(event=>
          event.kindCode===50 && event.operationCode===370?[event.groupNo]:[]),[1,2,3,2,3])
      }
      if(mode==='dedup') assert.equal(answer.split('合计 656 元').length,2)
      if(amend) {
        assert.doesNotMatch(answer,/656 元|12 人|44 元/u)
        assert.deepEqual((await job.read())?.progress.flatMap(event=>
          event.kindCode===50 && event.operationCode===370?[event.groupNo]:[]),[1,2,3,1,2])
      }
      assert.deepEqual(calls,['plan','tool',...mode==='decisionRetry'?['tool']:[],'cost','rain',
        ...amend?['tool','cost']:mode==='correction'?['cost']:[],'sign',...mode==='retry'?['sign']:[],
        'edit','review',...last || mode.startsWith('review')?['review']:merge?['edit','review']:localized?['rain','sign','edit','review']:[]],mode)
      const expected=calls.map(name=>[name==='plan'?34:name==='edit'?28:name==='review'?30:26,20])
      if(mode==='retry') expected[4][1]=30
      if(mode==='decisionRetry') expected[1][1]=30
      if(mode==='correction') expected[2][1]=30
      if(mode.startsWith('review')) expected[6][1]=30
      assert.deepEqual(await job.usage(),expected,mode)
      const used=await store.transaction(binding,db=>db.query(
        'SELECT step_no,tool_code FROM app.work_steps($1) WHERE kind_code=10 ORDER BY step_no',[job.eventKey]))
      assert.deepEqual(used.rows.map(row=>[row.step_no,row.tool_code]),amend?[[2,50],[5,50]]:[[mode==='decisionRetry'?3:2,50]])
    }
    assert.ok(await store.transaction(binding,db=>closeRun(db,binding,job.marker,RunStage.Delivered)))
    if(mode==='amend') {
      const work=await store.transaction(binding,async db=>{
        const {rows:[row]}=await db.query('SELECT id FROM app.agent_work WHERE event_key=$1',[job.eventKey])
        return readWork(db,binding,row.id)
      })
      assert.equal(work?.brief,question.replace('12人','18人'))
      assert.equal(work?.question,question)
    }
  }
  console.info('PASS 原生工具驱动三项分工，工具与分支失败补做、密文隔离、证据恢复、人数修订、超支和超限兜底、合稿去重、错误分工定位及重启后局部修订')
}


const budgetWaits=24
async function budgetTests(a:Account,b:Account) {
  const zero=process.argv.includes('--zero')
  const stop='本次请求超出单任务或当日文字预算，已停止。未发出本批请求。'
  const exercise=async(owner:Account)=>{
    let calls=0,active=0,peak=0
    const {store,binding}=owner
    const topics=['松林书社','半夏书社'].map(name=>({name,text:'给'+name+'制定读书会方案和风险应对',
      sessionId:'budget-'+name,eventId:'test-'+name,maxSteps:8}))
    if(process.argv.includes('--raised') || process.argv.includes('--changed')) {
      const {rows}=await store.transaction(binding,db=>db.query('SELECT '+runCursorSql+
        ' AS id,event_key,marker FROM app.agent_run r WHERE stage_code=10'))
      assert.equal(rows.length,1)
      const {id,marker,event_key}=rows[0]
      const topic=topics.find(t=>digest('chat',t.sessionId,t.eventId)===event_key)!
      assert.ok(topic)
      const go=()=>store.transaction(binding,db=>controlRun(db,binding,randomUUID(),{id,versionNo:2*budgetWaits,actionCode:20}))
      if(process.argv.includes('--changed')) {
        await assert.rejects(go())
        return
      }
      await go()
      const input={text:'多智能体协作：'+topic.text,sessionId:topic.sessionId,eventId:topic.eventId}
      const answer=topic.name+'读书会安排签到及交流，遇雨改在室内举行。'
      const service=chatService(store,'synthetic-only',imageApi(store,()=>assert.fail('禁止生图')),async(_,init)=>{
        const arg=JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
        if(++calls===1) {
          assert.match(JSON.stringify(arg),/合成策划/u)
          assert.match(JSON.stringify(arg),/合成风险/u)
          return reply(answer)
        }
        return envelope({decision:'pass',...Object.fromEntries(arg.numbered.map(([i]:[number])=>['c'+i,'ok'])),answer:''})
      })
      const worker=recoveryWorker(store,service.respond,async m=>m===marker?input:null)
      worker.close()
      await worker.tick()
      assert.equal(calls,2)
      assert.equal((await store.transaction(binding,db=>readReceipt(db,binding,marker)))?.reply,answer)
      assert.ok(await store.transaction(binding,db=>closeRun(db,binding,marker,RunStage.Delivered)))
      return
    }
    const first=await setup(owner,topics[0].text,true,zero?undefined:topics[0])
    const second=await setup(owner,topics[1].text,true,zero?undefined:topics[1])
    const request:typeof fetch=async()=>{
      peak=Math.max(peak,++active)
      calls++
      await setImmediate()
      active--
      return reply(calls===1?'合成策划':'合成风险')
    }
    await Promise.all([first,second].map(async job=>{
      const outcome=await job.worker(request).run(job.turn)
      if(outcome===pausedChat) {
        assert.equal(zero,false)
        const id=await store.transaction(binding,async db=>(await db.query('SELECT '+runCursorSql+
          ' AS id FROM app.agent_run r WHERE marker=$1 AND stage_code=10',[job.marker])).rows[0].id)
        await job.worker(request).tick()
        const go=(versionNo:number)=>store.transaction(binding,db=>controlRun(db,binding,randomUUID(),{id,versionNo,actionCode:20}))
        // 另一账号模拟已积累 53 条有效进度的长任务，同一断点续作不能被长度保护误杀。
        const long=owner===b
        if(long) await store.transaction(binding,async db=>{
          const {rows:[before]}=await db.query('SELECT progress FROM app.agent_run WHERE marker=$1 FOR UPDATE',[job.marker])
          const earlier=Array.from({length:55-before.progress.length},(_,i)=>({
            kindCode:50,operationCode:310,phaseCode:i%2?20:10,
          }))
          await db.query('UPDATE app.agent_run SET progress=$2::jsonb || progress WHERE marker=$1',[job.marker,JSON.stringify(earlier)])
        })
        let maxLength=0
        for(let wait=1;wait<=budgetWaits;wait++) {
          const {rows:[state]}=await store.transaction(binding,db=>db.query(
            'SELECT progress,stage_code,recover_until,checkpoint IS NOT NULL AS saved FROM app.agent_run WHERE marker=$1',[job.marker]))
          assert.equal(state.stage_code,10,'第 '+wait+' 次额度等待不应作废断点')
          assert.equal(state.saved,true)
          const timeline=await store.transaction(binding,db=>runCenter(db,binding,randomUUID(),{kind:'timeline',cursor:null,monitor:true}))
          assert.ok(isTimeline(timeline))
          const item=timeline.list.find(r=>r.monitor?.control?.id===id)
          assert.equal(item?.steps.filter(s=>s.kind===120).length,wait)
          const control=item?.monitor?.control
          assert.equal(control?.waitCode,500)
          assert.equal(control?.versionNo,wait*2)
          maxLength=Math.max(maxLength,state.progress.length)
          assert.equal((await job.usage()).length,2)
          if(wait>1) await assert.rejects(go(2))
          if(long && wait===2) assert.equal(state.progress.length,55)
          if(long && wait===3) {
            // 再模拟入口已达长度保护的旧流水，已完成步骤仍可见。
            const pair=[10,20].map(phaseCode=>({kindCode:50,operationCode:310,phaseCode}))
            await store.transaction(binding,db=>db.query('UPDATE app.agent_run SET progress=$2::jsonb || progress WHERE marker=$1',
              [job.marker,JSON.stringify(pair)]))
          }
          if(long && wait===4) {
            assert.ok(state.progress.length<55)
            assert.ok(state.progress.filter((e:ChatProgress)=>e.kindCode===50 && e.operationCode===310 && e.phaseCode===20).length>=24)
          }
          if(wait===budgetWaits) break
          await go(wait*2)
          await assert.rejects(go(wait*2))
          await Promise.all([job.worker(request).tick(),job.worker(request).tick()])
        }
        if(long) assert.equal(maxLength,55)
        else assert.ok(maxLength<20)
        console.log('PASS 额度不足连续等待',budgetWaits,'次，拒绝旧版本并保留两个成功分工，最长进度',maxLength)
        return
      }
      assert.equal(outcome,stop)
      assert.equal((await job.read())?.reply,stop)
      await job.worker(request).tick()
      assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,job.marker,RunStage.Delivered)))
    }))
    assert.equal(calls,zero?0:2)
    assert.equal(peak,zero?0:1)
    const counts=(await Promise.all([first.usage(),second.usage()])).map(list=>list.length).sort()
    assert.deepEqual(counts,[0,zero?0:2])
    const ordinary=await setup(owner,'写两句关于星空的短句',false)
    assert.equal(await ordinary.worker(request).run(ordinary.turn),stop)
    assert.deepEqual(await ordinary.usage(),[])
    assert.ok(await owner.store.transaction(owner.binding,db=>closeRun(db,owner.binding,ordinary.marker,RunStage.Delivered)))
  }
  await Promise.all([exercise(a),exercise(b)])
  if(process.argv.includes('--raised')) return console.log('PASS 管理员调额后只续做合稿和终审，双账号成功分支不重复')
  if(process.argv.includes('--changed')) return console.log('PASS 额度暂停后执行策略改变则拒绝继续')
  console.log('PASS 两员工各两任务竞争、整批预占、并发一、无重发、普通聊天拒绝，单任务零额度',zero)
}

try {
  const [a,b]=await Promise.all(stores.map(account))
  if(process.argv.includes('--agent-budget')) await budgetTests(a,b)
  else {
    await measuredBranches(a,b)
    await briefs(a,b)
    await assignments(a,b)
    await workflows(a,b)
    await retryBranches(a,b)
    await retryRoles(b)
    await retryChain(a)
    await autonomous(b,a)
    await limitsAndIsolation(a,b)
    await numericDelivery(a,b)
    await calculatedBriefs(a,b)
    await metered(a,b)
    await teamTasks(a,b)
    await localTasks(a,b)
  }
  for(const {store,binding} of [a,b])
    await store.transaction(binding,async db=>{
      const {rows:[row]}=await db.query(`SELECT NOT EXISTS (SELECT 1 FROM app.image_task)
        AND NOT EXISTS(SELECT 1 FROM app.chat_usage WHERE status_code=10)
        AND NOT EXISTS(SELECT 1 FROM app.agent_run WHERE stage_code IN (20,30))
        AND (SELECT count(*) FROM app.agent_run WHERE stage_code=10)=$1
        AND (SELECT count(*) FROM app.agent_run WHERE stage_code=10 AND lease_until=recover_until AND
          progress->-2->>'operationCode'='500' AND progress->-1->>'operationCode'='400')=$1 AS done`,
          [process.argv.includes('--agent-budget') && !process.argv.includes('--raised')?1:0])
      assert.ok(row.done)
    })
} finally { await Promise.all(stores.map(store=>store.close())) }
