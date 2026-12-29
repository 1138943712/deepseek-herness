import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultAgentPolicy as policy } from '../../packages/contracts/agent-settings.ts'
import { branchInput } from '../../apps/gateway/branch-input.ts'
import { deliverChecked } from '../../apps/gateway/branch-delivery.ts'
import { factIssue } from '../../apps/gateway/branch-facts.ts'
import { runMeasures,verifyReceipt } from '../../apps/gateway/branch-proof.ts'
import { writeBrief } from '../../apps/gateway/team-brief.ts'
import { briefConstraints } from '../../apps/gateway/team-constraints.ts'
import { draftBranch } from '../../apps/gateway/team-coordinator.ts'
import { editor } from '../../apps/gateway/team-flow.ts'
import { checkBrief } from '../../apps/gateway/team-quality.ts'

const key='synthetic-only'
const question='请自主规划青禾书社读书会方案，参与人数12人，每人餐费38元，场地费200元，总预算700元，先核算总费用和结余，再根据预算安排签到流程，最后列出雨天预案。'
function ledger(source:string) {
  const input=branchInput(source)
  assert.ok(input)
  const raw=runMeasures([{id:'measure',name:'calculate'}],policy,input,key)
  const receipt=verifyReceipt(raw,policy,input,key)
  assert.ok(receipt && receipt.evidence.kind==='expense')
  return {...receipt,evidence:receipt.evidence}
}
const receipt=ledger(question)
const {evidence}=receipt
const over=ledger(question.replace('12人','18人')).evidence
const exact=ledger(question.replace('700元','656元')).evidence

for(const [valid,invalid] of [
  ['餐费按38元/人','餐费按456元/人'],
  ['餐费（38元/人）','场地费（200元/人）'],
  ['人均38元的餐费','人均456元的餐费'],
  ['每人38元餐费','每人38元保险费'],
  ['按38元/人的餐费标准','按38元/人的场地费标准'],
  ['餐费标准为38元/人','餐费标准为38元/组'],
  ['每人餐费38元和场地费200元','每人餐费38元和每人场地费200元'],
  ['人均餐费38元加场地费200元','人均餐费38元加车费200元'],
  ['餐费总计456元','餐费总计656元'],
  ['餐费共计456元','餐费合计456元/人'],
  ['费用合计656元','保险费合计656元'],
  ['餐费单价38元','新增每人餐费38元'],
  ['餐费每人38元','另收38元/人的餐费'],
  ['场地费200元','另付场地费200元'],
  ['餐费38元/人','38元/人'],
  ['餐费456元','午餐费456元'],
  ['餐费小计456元','餐费小计456元/人'],
  ['餐费按38元/人','餐费按38元/人次'],
  ['人均餐费38元','餐费按38元/人/天'],
  ['餐费38元/人','每份餐费38元'],
  ['按每人38元的餐费备餐','另收按每人38元的餐费'],
  ['餐费为38元/人','车费按38元/人的餐费标准'],
  ['人均餐费38元','每人餐费38元另收场租200元'],
  ['场地费共200元','每人场租费200元'],
  ['餐费合计456元','餐费总计38元/人'],
  ['餐费按每人38元','额外支付每人餐费38元'],
  ['按38元/人的餐费','额外支付每人38元餐费'],
  ['餐费按38元/人标准','餐费38元/人的车费'],
]) test('逐笔核对分项 · '+valid+' / '+invalid,()=>{
  assert.equal(factIssue(evidence,valid),undefined,valid)
  assert.ok(factIssue(evidence,invalid),invalid)
})

for(const [claim,surplus,even,deficit] of [
  ['总支出未超过总预算',true,true,false],
  ['实际开支没有超出总经费',true,true,false],
  ['总费用不高于预算',true,true,false],
  ['费用已控制在预算以内',true,true,false],
  ['总支出在预算范围之内',true,true,false],
  ['实际支出控制在700元以内',true,false,false],
  ['总费用控制在700元的预算内',true,false,false],
  ['总支出控制在701元以内',false,false,false],
  ['车费控制在700元以内',false,false,false],
  ['无法控制在预算内',false,false,true],
  ['现有支出不在预算范围内',false,false,true],
  ['实际开销未控制在预算内',false,false,true],
  ['总费用超过总预算',false,false,true],
  ['支出比预算少',true,false,false],
  ['尚有结余',true,false,false],
  ['经费没有结余',false,true,true],
  ['工作人员如有余力可安排志愿者',true,true,true],
  ['总支出未超过700元的预算',true,false,false],
  ['总支出未超过701元的预算',false,false,false],
  ['超支了184元',false,false,true],
  ['预算高于总费用',true,false,false],
  ['预算低于实际支出',false,false,true],
  ['总费用刚好等于总预算',false,true,false],
  ['本次预算结余0元',false,true,false],
  ['预算足够',true,true,false],
  ['费用等于预算但又超支',false,false,false],
  ['总支出低于预算44元',true,false,false],
  ['总费用比预算少44元',true,false,false],
  ['支出比总预算多184元',false,false,true],
  ['总费用高于预算184元',false,false,true],
  ['总费用超过了预算184元',false,false,true],
  ['总费用比预算少184元',false,false,false],
  ['支出比总预算多44元',false,false,false],
  ['总费用没有超出预算184元',false,false,false],
  ['实际开支低于预算700元',false,false,false],
  ['若超支则先调整餐费',true,true,true],
  ['建议调整后尽量控制在预算内',true,true,true],
] as const) test('预算方向 · '+claim,()=>{
  for(const [proof,valid] of [[evidence,surplus],[exact,even],[over,deficit]] as const)
    assert.equal(factIssue(proof,claim)===undefined,valid,proof.balance+' / '+claim)
})

test('核算分工经合稿、终审和交付保留正确单价，拦截把小计写作人均的分工和终审稿',async()=>{
  const constraints=briefConstraints(question)
  const budget='青禾书社按38元/人的餐费标准备餐，场地费200元，费用合计656元，支出未超过总预算。'
  const wrong=budget.replace('38元','456元')
  const plan='入口签到，雨天转室内。'
  const config={count:2,dynamic:true,canDefer:false,fix:false,redo:false,evidence}
  const requests:string[][]=[]
  function options(value:object) {
    const request:typeof fetch=async(_,init)=>{
      const {messages}=JSON.parse(String(init?.body))
      requests.push(messages.map((row:{role:string})=>row.role))
      return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}],
        usage:{prompt_tokens:15,completion_tokens:10}})
    }
    return {key,request,signal:new AbortController().signal,maxTokens:1024,requestTimeoutMs:1000}
  }
  const group=constraints.clauses.slice(0,6).join('，')
  const failed=await draftBranch(options({answer:wrong}),group,{...config,id:1,inputs:[],receipt})
  assert.equal(failed.failure,'invalid_output')
  assert.equal(failed.correctable,true)
  const first=await draftBranch(options({answer:budget}),group,{...config,id:1,inputs:[],receipt,fix:true})
  assert.equal(first.value,budget)
  const next=await draftBranch(options({answer:plan}),constraints.clauses.slice(6).join('，'),
    {...config,id:2,inputs:[{id:1,draft:first.value}]})
  assert.equal(next.value,plan)
  const merged=await writeBrief(options({answer:budget+plan}),editor,question,
    {parts:[first.value,next.value]},undefined,{evidence})
  assert.equal(merged.value,budget+plan)
  const statuses=Object.fromEntries(constraints.clauses.map((_,i)=>['c'+(i+1),'ok']))
  for(const changed of [false,true]) {
    const decision=changed?{decision:'repair',...statuses,c3:'fixed',answer:wrong+plan}:{decision:'pass',...statuses,answer:''}
    const review=await checkBrief(options(decision),question,constraints,merged.value,false,{evidence})
    assert.ok(review.value && review.value.action!=='replan')
    const delivered=deliverChecked(question,constraints,review.value.answer,evidence)
    if(changed) {
      assert.equal(delivered.reason,'budget')
      assert.ok(!delivered.answer.includes(wrong))
    } else {
      assert.equal(delivered.reason,undefined)
      assert.ok(delivered.answer.includes(budget+plan))
      assert.match(delivered.answer,/合计 656 元，预算 700 元，结余 44 元/u)
    }
  }
  assert.deepEqual(requests.map(roles=>roles.filter(r=>r==='tool').length),[1,1,0,0,0,0])
})
