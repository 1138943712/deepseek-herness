import assert from 'node:assert/strict'
import test from 'node:test'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { checkBrief } from '../../apps/gateway/team-quality.ts'
import { checkDelivery } from '../../apps/gateway/team-numbers.ts'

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
        assert.equal(/每场只写一次.*换场和总用时用分钟/u.test(instructions),q===schedule)
        assert.equal(/分项金额/u.test(instructions),q===budget)
        if(q===budget) assert.doesNotMatch(instructions,/排班|场次|换场/u)
        const data=JSON.parse(request.messages[1].content)
        assert.match(data.localCheck.join(' '),rule)
        assert.ok(!data.localCheck.join(' ').includes(q))
        assert.equal(data.question,q)
        const corrections=Object.fromEntries(constraints.clauses.map((_,i)=>['c'+(i+1),i?'ok':'fixed']))
        const content=JSON.stringify({decision:'repair',...corrections,answer:good})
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
