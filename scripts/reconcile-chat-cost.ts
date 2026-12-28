/** 单笔离线对账。仅本机运维终端以标准输入提供可信账单，默认执行完整核对后回滚。 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { live } from './pilot-backup.ts'
import { fields } from '../packages/contracts/memory.ts'

const maxBytes=2048
const invalid={code:2,message:'仅支持无参数预检或 --apply。请从标准输入提供一笔完整的人民币账单。'}
const uncertain={code:1,message:'未确认对账结果。请先核对可信账单、原记录和数据库状态，勿自动重试。'}
const keys=['providerRequestId','inputTokens','outputTokens','costCny','currency']
const args=['--host=unix:///var/run/docker.sock','compose','--env-file','/dev/null',...live.slice(1),
  'exec','-T','db','psql','-X','-w','-qAt','-h','/var/run/postgresql','-U','postgres','-d','pilot',
  '-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate']

type Runner=(args:string[],stdin:string)=>{status:number|null;stdout:string}

function tokens(n:unknown):n is number {
  return typeof n==='number' && Number.isInteger(n) && n>=0 && n<=2147483647
}

function values(raw:string) {
  if(Buffer.byteLength(raw)>maxBytes) return
  let bill:unknown
  try { bill=JSON.parse(raw) } catch { return }
  if(!fields(bill,keys)) return
  const {providerRequestId:id,inputTokens,outputTokens,costCny,currency}=bill
  if(typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(id) || /^sk[-_]/iu.test(id) ||
    !tokens(inputTokens) || !tokens(outputTokens) || currency!=='CNY' ||
    typeof costCny!=='string' || !/^(?:0|[1-9]\d{0,9})\.\d{10}$/u.test(costCny)) return
  // 允许的键和值都不含空白。对照原 JSON 拒绝重复键、转义重名、指数和会被 JS 舍入的 token。
  if(raw.replace(/[ \t\n\r]/gu,'')!==JSON.stringify(bill)) return
  return [id,inputTokens,outputTokens,costCny]
}

/** 仅读取受限的 t/f 回执。预检、提交和未知结果均不回显参数或客户端错误。 */
export function reconcileChatCost(options:string[],input:string,run:Runner) {
  const apply=options.length===1 && options[0]==='--apply'
  if(options.length && !apply) return invalid
  const params=values(input)
  if(!params) return invalid
  // psql 18 的 \bind 在扩展协议中单独发送参数，SQL 文本不含账单值。
  // 绑定元命令只允许上面已校验的 ASCII 值，不能包含引号或元命令。
  const stdin=[
    'BEGIN ISOLATION LEVEL READ COMMITTED;',
    "SET LOCAL lock_timeout = '2s';",
    "SET LOCAL statement_timeout = '5s';",
    "SET LOCAL idle_in_transaction_session_timeout = '5s';",
    'SET LOCAL log_parameter_max_length = 0;',
    'SET LOCAL log_parameter_max_length_on_error = 0;',
    'SET LOCAL ROLE pilot_owner;',
    'SELECT app.reconcile_chat_cost($1::text,$2::integer,$3::integer,$4::numeric) AS updated',
    '\\bind '+params.map(value=>"'"+value+"'").join(' '),
    '\\g',
    apply?'COMMIT;':'ROLLBACK;',
    '\\echo reconciled','',
  ].join('\n')
  try {
    const {status,stdout}=run(args,stdin)
    if(status!==0) return uncertain
    if(stdout==='f\nreconciled\n') return {code:0,message:'该笔账单已核对一致，未重复登记。'}
    if(stdout==='t\nreconciled\n') return {code:0,message:apply?'实付金额与结算审计已登记。':'预检通过，事务已回滚。'}
  } catch { return uncertain }
  return uncertain
}

async function main() {
  const options=process.argv.slice(2)
  if(process.stdin.isTTY || options.length>1 || options.length===1 && options[0]!=='--apply') return invalid
  const chunks:Buffer[]=[]
  let bytes=0
  for await(const chunk of process.stdin) {
    bytes+=chunk.length
    if(bytes>maxBytes) return invalid
    chunks.push(chunk)
  }
  const input=Buffer.concat(chunks).toString('utf8')
  return reconcileChatCost(options,input,(args,stdin)=> {
    const child=spawnSync('docker',args,{cwd:resolve(import.meta.dirname,'..'),input:stdin,encoding:'utf8',
      env:{PATH:process.env.PATH,HOME:process.env.HOME},stdio:['pipe','pipe','pipe'],timeout:15000,maxBuffer:8192})
    return {status:child.error?null:child.status,stdout:child.stdout}
  })
}

if(import.meta.main) {
  const result=await main().catch(()=>uncertain)
  if(result.code) console.error(result.message)
  else console.log(result.message)
  process.exitCode=result.code
}
