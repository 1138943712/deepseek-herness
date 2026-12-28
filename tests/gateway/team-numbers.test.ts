import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { checkBrief } from '../../apps/gateway/team-quality.ts'
import { checkDelivery, finalizeBrief } from '../../apps/gateway/team-numbers.ts'

const budget='为小书屋做一份读书会方案，预算上限500元，列出三项开支和合计。'
const draft='印刷100元，茶点250元，布置160元，合计480元。'
const fixed='印刷100元，茶点250元，布置130元，合计480元。'
const schedule='给出具体排班，80人参加，分两场，每场最多40人，必须错时，主持人09:00到12:00，每场75分钟，换场至少15分钟。'

test('只将可复核的本地问题交给第四步，不引入另一轮数据，修改后再算一次',async()=>{
  for(const [q,bad,good,rule] of [[budget,draft,fixed,/合计/],
    [schedule,'第一场09:00–10:15，40人。第二场10:29–11:44，40人。','第一场09:00–10:15，40人。第二场10:30–11:45，40人。',/换场/],
    ['请拟活动方案，约两百字。','文'.repeat(159),'文'.repeat(200),/160.*240/]] as const) {
    const constraints=briefConstraints(q)
    let count=0
    const result=await checkBrief({key:'local-test',maxTokens:1000,signal:AbortSignal.timeout(2000),requestTimeoutMs:1000,
      request:async(_,init)=>{
        count++
        const request=JSON.parse(String(init?.body))
        assert.equal(request.tool_choice,'none')
        const instructions=request.messages[0].content
        assert.equal(/排班/u.test(instructions),q===schedule)
        assert.equal(/分项金额/u.test(instructions),q===budget)
        if(q===budget) assert.doesNotMatch(instructions,/排班|场次|换场/u)
        const data=JSON.parse(request.messages[1].content)
        if(data.facts) assert.match(data.localCheck.join(' '),/纯文字段落/u)
        else assert.match(data.localCheck.join(' '),rule)
        assert.ok(!data.localCheck.join(' ').includes(q))
        assert.equal(data.question,q)
        const corrections=Object.fromEntries(constraints.clauses.map((_,i)=>['c'+(i+1),i?'ok':'fixed']))
        const content=JSON.stringify(data.facts?
          {ok:constraints.clauses.slice(1).map((_,i)=>i+2),fixed:[1],unknown:[],conflict:[],answer:good}:
          {decision:'repair',...corrections,answer:good})
        return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}]})
      }},q,constraints,bad)
    assert.equal(count,1)
    assert.equal(result.value?.action,'repair')
    assert.deepEqual(checkDelivery(q,constraints,good),[])
    assert.match(checkDelivery(q,constraints,bad).join(' '),rule)
  }
})
test('正确的字数与排班不能抵消预算错一分，澄清提示不泄露正文',()=>{
  const q=budget+'不超过两百字。'
  const issues=checkDelivery(q,briefConstraints(q),fixed.replace('480','480.01'))
  assert.match(issues.join(' '),/合计/)
  assert.doesNotMatch(issues.join(' '),/小书屋|480|茶点/)
  assert.deepEqual(checkDelivery(q,briefConstraints(q),fixed),[])
  assert.match(checkDelivery(q,briefConstraints(q),'文'.repeat(201)).join(' '),/200/)
})

test('成稿和拒绝主因按原话重建，错误数值、字数及约束不得放行',()=>{
  const result=(q:string,answer:string)=>finalizeBrief(q,briefConstraints(q),answer)
  const clean='小书屋举办共读，邀请读者朗读。现场拥挤时引导排队。'
  const good=result(budget,clean)
  assert.equal(good.reason,undefined)
  assert.match(good.answer,/小书屋.*共读[\s\S]*合计450元.*结余50元/u)
  assert.equal(result(budget,clean+'改为300元').reason,'structure')
  assert.equal(result(budget+'约两百字。',clean).reason,'length')
  assert.equal(result('预算上限500元','合计550元').reason,'budget')
  assert.equal(result('给出具体排班，分两场，须错时，每场60分钟。','第一场09:00–10:00，20人。第二场09:30–10:30，20人。').reason,'schedule')
  assert.equal(result('写明翠竹书社全名，制定活动安排。','准备活动材料。').reason,'name')
  assert.equal(result('活动文案不少于五十字。','活动安排。').reason,'length')
  assert.equal(result('请制定活动方案，禁止使用表格。','|名称|内容|\n|---|---|\n|标题|春风|').reason,'other')
})

test('复核成稿时单独给出正文范围，合计和数字结论不能被补写到导语中',async()=>{
  const q=budget+'约两百字。'
  const terms=briefConstraints(q)
  const draft='小书屋活动安排。'
  const statuses={ok:terms.clauses.map((_,i)=>i+1),fixed:[],unknown:[],conflict:[]}
  const response=await checkBrief({key:'only-for-tests',signal:AbortSignal.timeout(2000),maxTokens:1200,
    requestTimeoutMs:1000,request:async(_,init)=>{
      const {messages,tool_choice}=JSON.parse(String(init?.body))
      assert.equal(tool_choice,'none')
      assert.match(messages[0].content,/draft 加 facts/u)
      const example=messages[0].content.split('\n').find((line:string)=>line.startsWith('{'))
      assert.deepEqual(JSON.parse(example),{...statuses,answer:''})
      assert.doesNotMatch(messages[0].content,/小书屋|450元/u)
      const {bodyRange,bodyTarget,facts,localCheck}=JSON.parse(messages[1].content)
      assert.equal(bodyRange[0]+facts.length,160)
      assert.equal(bodyRange[1]+facts.length,240)
      assert.equal(bodyTarget+facts.length,200)
      assert.deepEqual(localCheck.length,1)
      assert.match(localCheck[0],/当前正文/u)
      const content=JSON.stringify({...statuses,answer:''})
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}]})
    }},q,terms,draft)
  assert.equal(response.value?.action,'pass')
  assert.equal(finalizeBrief(q,terms,response.value!.answer).reason,'length')
})

test('核算任务仅用逐条状态推导动作，拒绝重名、漏项、状态矛盾及额外字段',async()=>{
  const q='预算上限300元，列出三项开支和合计。'
  const terms=briefConstraints(q)
  assert.equal(terms.clauses.length,2)
  const draft='读者签到后自由交流。'
  const check=(content:string)=>checkBrief({key:'tests-only',maxTokens:800,requestTimeoutMs:1000,
    signal:AbortSignal.timeout(2000),request:async()=>Response.json({choices:[{
      finish_reason:'stop',message:{role:'assistant',content},
    }]})},q,terms,draft)
  const pass={ok:[1,2],fixed:[],unknown:[],conflict:[],answer:''}
  const repair={...pass,ok:[2],fixed:[1],answer:'读者签到后轮流领读。'}
  const ask={...pass,ok:[],unknown:[1],conflict:[2]}
  for(const [value,action] of [[pass,'pass'],[repair,'repair'],[ask,'clarify']] as const)
    assert.equal((await check(JSON.stringify(value))).value?.action,action)
  for(const value of [
    {...pass,answer:'擅自替换'},{...pass,ok:[1]},{...pass,ok:['1',2]},{...pass,ok:[1,1,2]},
    {...pass,ok:[1,2,3]},{...pass,ok:[1.5,2]},{...pass,ok:[0,1]},{...pass,ok:[1],fixed:[2]},
    {...repair,ok:[],unknown:[2]},{...ask,answer:'替换'},{...pass,decision:'pass'},
    {c1:'ok',c2:'ok',answer:''},{...pass,unknown:null},
  ])assert.equal((await check(JSON.stringify(value))).failure,'invalid_output')
  assert.equal((await check('{"ok":[1],"\\u006fk":[1,2],"fixed":[],"unknown":[],"conflict":[],"answer":""}')).failure,'invalid_output')
})
