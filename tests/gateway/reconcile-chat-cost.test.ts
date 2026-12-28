import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { reconcileChatCost } from '../../scripts/reconcile-chat-cost.ts'

const bill={providerRequestId:'synthetic-private-07',inputTokens:1245,outputTokens:81,costCny:'0.0001042300',currency:'CNY'}
const raw=JSON.stringify(bill)
const forbidden=/synthetic-private|0\.0001042300|1245|password|SECRET/u
const ok=(first=true)=>({status:0,stdout:(first?'t':'f')+'\nreconciled\n'})

test('无参数只预检，绑定值只通过标准输入发送，本机固定数据库及角色，按十位小数精确送入',()=>{
  for(const apply of [false,true]) {
    let calls=0
    const result=reconcileChatCost(apply?['--apply']:[],JSON.stringify(bill,null,2)+'\n',(args,stdin)=>{
      calls++
      assert.doesNotMatch(args.join(' '),forbidden)
      assert.match(args.join(' '),/^--host=unix:\/\/\/var\/run\/docker.sock compose /u)
      assert.match(args.join(' '),/-p dsh-enterprise-pilot -f compose.yaml exec -T db psql -X /u)
      assert.match(args.join(' '),/-U postgres -d pilot/u)
      assert.match(args.join(' '),/ON_ERROR_STOP=1/u)
      assert.match(stdin,/BEGIN ISOLATION LEVEL READ COMMITTED;/u)
      assert.match(stdin,/SET LOCAL ROLE pilot_owner;/u)
      assert.match(stdin,/SET LOCAL lock_timeout/u)
      assert.match(stdin,/log_parameter_max_length_on_error = 0/u)
      assert.match(stdin,/SELECT app\.reconcile_chat_cost\(\$1::text,\$2::integer,\$3::integer,\$4::numeric\) AS updated\n\\bind 'synthetic-private-07' '1245' '81' '0\.0001042300'\n\\g\n/u)
      assert.ok(stdin.endsWith((apply?'COMMIT;':'ROLLBACK;')+'\n\\echo reconciled\n'))
      assert.equal(stdin.match(/reconcile_chat_cost/g)?.length,1)
      return ok()
    })
    assert.equal(calls,1)
    assert.equal(result.code,0,result.message)
    assert.match(result.message,apply?/已登记/u:/预检.*已回滚/u)
    assert.doesNotMatch(result.message,forbidden)
  }
})

test('冲突、超时、残缺回执不自动重试、不回显数据库或错误原文，相同账单提示幂等',()=>{
  const repeated=reconcileChatCost(['--apply'],raw,()=>ok(false))
  assert.equal(repeated.code,0)
  assert.match(repeated.message,/已核对.*未重复/u)
  for(const response of [{status:3,stdout:'t\nreconciled\n'},{status:null,stdout:''},{status:0,stdout:'t\n'},
    {status:0,stdout:'t\nf\nreconciled\n'},{status:0,stdout:'SECRET=synthetic-private-07'},
    new Error('SECRET=password')]) {
    let calls=0
    const result=reconcileChatCost(['--apply'],raw,()=>{
      calls++
      if(response instanceof Error) throw response
      return response
    })
    assert.equal(calls,1)
    assert.notEqual(result.code,0)
    assert.doesNotMatch(result.message,forbidden)
    assert.match(result.message,/核对/u)
  }
})

test('仅接受单笔 CNY 凭证，明确的零费用与最大值有效，未提供或浮点金额、超限及伪输入被拒绝',()=>{
  for(const costCny of ['0.0000000000','0.0000000001','9999999999.9999999999']) {
    const json=JSON.stringify({...bill,costCny,inputTokens:0,outputTokens:2147483647})
    assert.equal(reconcileChatCost([],json,()=>ok()).code,0)
  }
  const invalid=['',raw+raw,'['+raw+']',raw.slice(1),raw+' '.repeat(2048),
    raw.replace('{','{"currency":"USD",'),raw.replace('{','{"curr\\u0065ncy":"USD",'),
    raw.replace('1245','1.245e3'),raw.replace('1245','1245.000000000000001'),
    ...[{costCny:null},{costCny:0},{costCny:'0.1'},{costCny:'0.00000000001'},{costCny:'10000000000.0000000000'},
      {costCny:'-0.0000000001'},{costCny:'0.0000000e10'},{costCny:'NaN'},{currency:'USD'},{currency:null},
      {priceVersion:10},{employeeId:'101'},{statusCode:20},{estimatedCost:bill.costCny},{currency:undefined},
      {inputTokens:-1},{inputTokens:null},{outputTokens:2147483648},{outputTokens:1.5},{outputTokens:'81'},
      {providerRequestId:''},{providerRequestId:"a' \\g"},{providerRequestId:'abc\n'},{providerRequestId:'sk-SECRET'},
      {providerRequestId:'a'.repeat(129)}].map(x=>JSON.stringify({...bill,...x}))]
  let calls=0
  for(const value of invalid) {
    const result=reconcileChatCost(['--apply'],value,()=>{calls++;return ok()})
    assert.equal(result.code,2)
    assert.doesNotMatch(result.message,forbidden)
  }
  for(const args of [['--force'],['--apply','--apply'],[raw],['--apply','--help']])
    assert.equal(reconcileChatCost(args,raw,()=>{calls++;return ok()}).code,2)
  assert.equal(calls,0)
})

test('命令行错误、空输入、超长输入均在启动数据库客户端前失败，不回显账单',()=>{
  for(const [options,input] of [
    [['--bad-option'],raw], [[], ''], [['--apply'],raw+' '.repeat(2048)], [[],raw+raw],
  ] as const) {
    const result=spawnSync(process.execPath,['scripts/reconcile-chat-cost.ts',...options],{
      env:{PATH:''},input,encoding:'utf8',timeout:5000,
    })
    assert.equal(result.status,2)
    assert.doesNotMatch(result.stdout+result.stderr,forbidden)
  }
})

test('本机 Docker 不可用时退出为未确认，不显示调用细节',()=>{
  const result=spawnSync(process.execPath,['scripts/reconcile-chat-cost.ts'],{
    env:{PATH:''},input:raw,encoding:'utf8',timeout:5000,
  })
  assert.equal(result.status,1)
  assert.match(result.stderr,/未确认/u)
  assert.doesNotMatch(result.stdout+result.stderr,forbidden)
})
