/** 本机阶段五。唯一写入目标是随机命名的隔离项目。只读对照现有库的授权、撤回、原单和卷外名额。 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { imageModel, ImageMode, ImageResult, taskIdPattern } from '../packages/contracts/image.ts'
import { ImageScope } from '../packages/contracts/image-scope.ts'
import { fields } from '../packages/contracts/memory.ts'
import { pilotOrigin } from '../packages/contracts/session.ts'
import { credentials } from './enterprise.ts'
import { check, databaseVersion, docker, execute, fingerprint, idle, live, loadPoint, pilotBatch, readPart, selfBatch, sql, volumes } from './pilot-backup.ts'

type Slot='a'|'b'
const slots=['a','b'] as const
const employee={a:101,b:102}
const project='pilot-drill-'+randomUUID()
const root=process.cwd()
let stage='检查恢复点'
const mode=process.argv[2]
const fresh=(a:ReturnType<typeof fingerprint>,b:ReturnType<typeof fingerprint>)=>{
  for(const key of Object.keys(a)){
    // 登录、读操作可以追加审计。其余变化均要求运维核对差异，脚本无权自行回放或抹掉它们。
    if(key!=='audit_event')check(a[key].sha===b[key]?.sha,'存在更新的 '+key+' 记录，禁止使用旧恢复点开放业务')
  }
}

// 一次读取一个账号的完整独立账本。只读常规小文件，拒绝链接和多余文件，避免按任务启动容器。
const readLedger=`
  import { lstatSync, readdirSync, readFileSync } from 'node:fs'
  const dir='/opt/image-ledger/'
  const records=readdirSync(dir).sort().map(name=>{
    const file=dir+name
    const stat=lstatSync(file)
    if(!stat.isFile() || stat.nlink!==1 || stat.size>4096) throw Error()
    return [name,readFileSync(file,'utf8')]
  })
  process.stdout.write(JSON.stringify(records))
`

/** 逐单比对卷外凭据、还原卷和库内登记。明确失败的自助单也会有已占用的尝试，不能跳过。 */
export function verifyLedger(slot:Slot,attempts:unknown,restored:string,current:string) {
  check(restored===current,'恢复点之后的独立生图记录不一致')
  let files:unknown
  try {files=JSON.parse(restored)} catch {throw Error('独立生图记录格式异常')}
  check(Array.isArray(attempts)&&Array.isArray(files),'缺少独立生图记录')
  const expected=new Map<string,object>()
  let original:string|undefined
  for(const item of attempts) {
    check(fields(item,['owner','mode','scope','result','received','task','event','model','batch','attempt','request','reviewed']),
      '真实尝试记录异常')
    const {owner,mode,scope,result,received,task,event,model,batch,attempt,request}=item
    check(owner===employee.a||owner===employee.b,'真实尝试不属于预期员工')
    if(owner!==employee[slot])continue
    const success=result===ImageResult.Success && received===true
    const acceptance=batch===pilotBatch && scope===null && success
    const reviewed=result===ImageResult.Unknown && item.reviewed===true && received===false
    const self=batch===selfBatch && scope===ImageScope.SelfService && (success || result===ImageResult.Failed || reviewed)
    check(mode===ImageMode.Live && (acceptance||self) && model===imageModel &&
      typeof task==='string' && taskIdPattern.test(task) && typeof attempt==='string' && taskIdPattern.test(attempt) &&
      typeof event==='string' && /^[a-f0-9]{64}$/.test(event) && typeof request==='string' && /^[a-f0-9]{64}$/.test(request),
      '生图用途、批次、任务或原单证据异常')
    const name=acceptance ? (slot==='a'?'R01':'R02') : 'self-'+task
    check(!expected.has(name),'重复的真实生图记录')
    if(acceptance)original=task
    expected.set(name,{batch,name,task,event,attempt,request,model})
  }
  check(original && expected.size===files.length,'验收或自助生图凭据数量不符')
  for(const pair of files) {
    check(Array.isArray(pair) && pair.length===2 && typeof pair[0]==='string' && typeof pair[1]==='string',
      '独立生图凭据格式异常')
    const [name,data]=pair
    let record:unknown
    try {record=JSON.parse(data)} catch {throw Error('独立生图凭据内容异常')}
    check(isDeepStrictEqual(record,expected.get(name)) && expected.delete(name),'真实任务和独立账本不一致')
  }
  check(expected.size===0,'缺失独立生图凭据')
  return original
}
function isolatedConfig(work:string) {
  const config=JSON.parse(docker(...live,'config','--format','json'))
  // 重新分配所有命名资源。禁止发布端口、继承外部网络、复用原卷或真实配置。
  const remap=(src:object,body:(name:string)=>object)=>Object.fromEntries(Object.keys(src).map(name=>[name,body(name)]))
  const services=config.services
  check(Object.keys(services).sort().join()==='db,entry-a,entry-b,migrate,portal,web-a,web-b,worker','未知服务')
  delete services.worker
  for(const [name,service] of Object.entries(services) as [string,typeof services.db][]){
    check(!service.privileged && !service.container_name && !service.volumes_from &&
      !service.devices && !service.external_links && !service.configs,'拒绝额外宿主绑定')
    if(name.startsWith('web-'))check(service.network_mode==='none','工作区需断网')
    else check(!service.network_mode && Object.keys(service.networks).length>0,'网络配置不符')
    for(const m of service.volumes)check(m.type==='volume' && Object.hasOwn(config.volumes,m.source) ||
      m.type==='bind' && name==='migrate' && m.read_only && [root+'/db',root+'/tests/database'].includes(m.source),'非隔离挂载')
    delete service.ports
    delete service.build
    service.pull_policy='never'
  }
  const file=work+'/compose.json'
  const cfg={name:project,services,
    networks:remap(config.networks,()=>({internal:true})),
    volumes:remap(config.volumes,()=>({})),
    secrets:remap(config.secrets,key=>{
      check(/^(?:db_(?:admin|app|worker|agent_admin)|login_(?:[ab]|admin)|memory_[ab]|deepseek|grsai)$/.test(key),'未知凭据')
      return {file:work+'/.local/enterprise/'+key+(['deepseek','grsai'].includes(key)?'.env':'')}
    })}
  writeFileSync(file,JSON.stringify(cfg),{flag:'wx',mode:0o600})
  const prefix=['compose','-p',project,'-f',file]
  const parsed=JSON.parse(docker(...prefix,'config','--format','json'))
  for(const volume of Object.values(parsed.volumes) as {name:string}[])check(volume.name.startsWith(project+'_'),'非独立卷')
  for(const network of Object.values(parsed.networks) as {internal:boolean;name:string}[]){
    check(network.name.startsWith(project+'_')&&network.internal,'非隔离网络')
  }
  return prefix
}

async function drill() {
  process.umask(0o077)
  check(process.argv.length===4&&mode==='--isolated','需使用 --isolated 和恢复点编号')
  const start=Date.now()
  const point=loadPoint(process.argv[3])
  const snapshotVersion=point.tables.schema_migration.count
  const compare=(target:string[])=>fingerprint(target,snapshotVersion)
  const reference=compare(live)
  fresh(point.tables,reference)
  const work=mkdtempSync(resolve('.local/restore-'))
  let prefix:string[]=[]
  const run=(...args:string[])=>docker(...prefix,...args)
  const query=(statement:string)=>sql(prefix,statement)
  const up=(...names:string[])=>run('up','--no-build','-d','--wait','--no-deps','--wait-timeout','120',...names)
  try {
    stage='建立无外发临时配置'
    execute(process.execPath,[root+'/scripts/enterprise.ts','prepare'],undefined,work)
    const account=(slot:Slot)=>{
      try {process.chdir(work);return credentials(slot)}finally{process.chdir(root)}
    }
    prefix=isolatedConfig(work)
    stage='还原独立数据库'
    up('db')
    query('CREATE ROLE pilot_owner NOLOGIN; CREATE ROLE pilot_app LOGIN; CREATE ROLE pilot_worker LOGIN; REVOKE TEMPORARY ON DATABASE pilot FROM PUBLIC;')
    if(snapshotVersion>=13)query('CREATE ROLE pilot_agent_admin NOLOGIN NOINHERIT')
    execute('docker',[...prefix,'exec','-T','db','pg_restore','--single-transaction','--exit-on-error','-U','postgres','-d','pilot'],readPart(point,'db'))
    stage='核对表、权限与迁移'
    check(JSON.stringify(fingerprint(prefix))===JSON.stringify(point.tables),'还原内容不一致')
    idle(prefix)
    run('run','--rm','-T','--no-deps','migrate')
    check(databaseVersion(prefix)===13,'未完成 v13 迁移')
    fresh(point.tables,compare(prefix))
    check(query('SELECT app.prune_memory()')==='0','发现需清理的过期记忆，隔离等待复核')
    console.log('恢复',Object.keys(point.tables).length,'张表并逐表核对行数和摘要，v13 迁移检查通过')
    for(const name of volumes){
      stage='还原和比对 '+name
      const target=name.startsWith('home')?'/home/node':name.startsWith('assets')?'/opt/private-assets':'/opt/image-ledger'
      const service=(name.startsWith('home')?'web-':'entry-')+name.slice(-1)
      for(const option of ['-xf','-df']){
        execute('docker',[...prefix,'run','--rm','--no-deps','-T','--entrypoint','tar',service,option,'-','-C',target],readPart(point,name))
      }
    }
    stage='独立账本与绑定核对'
    const attempts:unknown=JSON.parse(query(`SELECT coalesce(json_agg(q),'[]'::json) FROM (
      SELECT t.employee_id AS owner,t.task_id AS task,t.event_key AS event,t.model_id AS model,
      t.execution_mode_code AS mode,t.request_scope_code AS scope,t.result_code AS result,
      t.reviewed_at IS NOT NULL AS reviewed,
      a.provider_task_id IS NOT NULL AS received,
      a.batch_id AS batch,a.attempt_id AS attempt,a.request_digest AS request
      FROM app.image_attempt a JOIN app.image_task t USING(employee_id,task_id)
      WHERE a.batch_id IS NOT NULL OR t.execution_mode_code=20) q`))
    const original=(slot:Slot)=>{
      const args=['--input-type=module','-e',readLedger]
      const restored=run('run','--rm','--no-deps','-T','--entrypoint','node','entry-'+slot,...args)
      const current=docker(...live,'exec','-T','entry-'+slot,'node',...args)
      return verifyLedger(slot,attempts,restored,current)
    }
    const task={a:original('a'),b:original('b')}
    check(Array.isArray(attempts),'真实尝试列表异常')
    check(query('SELECT count(*) FROM app.employee_binding WHERE status_code=10')==='2','存在已撤销绑定，保持停用')
    fresh(compare(prefix),compare(live))
    console.log('6 个卷逐一比对通过，两笔原验收及',attempts.length-2,'笔自助尝试与独立账本一致')
    stage='启动还原后的 Web 和企业入口'
    up('web-a','web-b')
    up('entry-a','entry-b')
    up('portal')
    const source=readFileSync('tests/web/recovery-client.ts','utf8')
    const assets=(slot:Slot)=>JSON.parse(query(`SELECT json_agg(json_build_object(
      'id',asset_id::text,'publicId',public_id,'size',byte_size,'hash',sha256) ORDER BY asset_id)
      FROM app.asset WHERE employee_id=`+employee[slot])) as {id:string;publicId:string;size:number;hash:string}[]
    const files={a:assets('a'),b:assets('b')}
    const marker='S06-'+randomUUID()
    const shared=(slot:Slot)=>files[slot].find(f=>f.id==='812')
    check(shared('a')&&shared('b')&&shared('a')?.hash!==shared('b')?.hash,'同号素材样例不完整')
    const probe=(slot:Slot,action:string,cookie='')=>{
      stage='复查 '+slot+' '+action
      const other=slot==='a'?'b':'a'
      const data={origin:pilotOrigin,slot,login:account(slot),action,cookie,marker,mine:files[slot],foreign:files[other].map(row=>row.publicId),
        task:task[slot],otherTask:task[other],foreignAsset:slot==='a'?'814':'813',memory:slot==='a'?'浅灰背景':'暖白背景'}
      return execute('docker',[...prefix,'exec','-T','portal','node','--input-type=module-typescript','-e',source],
        JSON.stringify(data)).toString()
    }
    const before={a:probe('a','verify'),b:probe('b','verify')}
    console.log('双账号登录，逐份核对本人文件并拒绝对方三种访问，共',files.a.length+files.b.length,'份，恢复至可读秒',(Date.now()-start)/1000)
    stage='仅中断临时数据库'
    run('kill','-s','SIGKILL','db')
    for(const slot of slots)probe(slot,'outage',before[slot])
    stage='数据库崩溃恢复'
    up('db')
    for(let i=0;i<30 && !query('SELECT NOT pg_is_in_recovery()').includes('t');i++)await wait(300)
    fresh(point.tables,compare(prefix))
    const refreshed={a:probe('a','verify'),b:probe('b','verify')}
    console.log('隔离库异常停止期间双账号拒绝读取，重启后原单、记忆、素材仍一致')
    for(const slot of slots) {
      const id=employee[slot]
      const other=slot==='a'?'b':'a'
      stage='仅在副本暂时移开同号文件'
      const move=(restore:boolean)=>{
        const file=shared(slot)?.publicId
        check(file&&/^[a-f0-9-]{36}$/.test(file),'文件编号不符')
        const path='/opt/private-assets/'+file+'.png'
        const temporary='/opt/private-assets/.drill-'+marker
        run('exec','-T','entry-'+slot,'mv','-n',...(restore?[temporary,path]:[path,temporary]))
      }
      move(false)
      try {
        probe(slot,'missing',refreshed[slot])
        probe(other,'verify')
      } finally { move(true) }
      refreshed[slot]=probe(slot,'verify')
      stage='在恢复副本中撤销授权'
      const version=Number(query('UPDATE app.employee_binding SET status_code=20 WHERE employee_id='+id+' RETURNING auth_version'))
      check(version>1 && fingerprint(prefix).employee_binding.sha!==reference.employee_binding.sha,'撤权未持久化')
      probe(slot,'stale',refreshed[slot])
      probe(other,'verify')
      run('restart','entry-'+slot)
      up('entry-'+slot)
      probe(slot,'denied')
      check(query('UPDATE app.employee_binding SET status_code=10 WHERE employee_id='+id+' AND auth_version='+version+
        ' RETURNING auth_version')===String(version+1),'绑定版本异常')
      probe(slot,'stale',refreshed[slot])
      refreshed[slot]=probe(slot,'verify')
    }
    stage='脱敏与异常审计'
    const logs=run('logs','--no-color')
    check(!logs.includes(marker)&&!logs.includes('浅灰背景')&&!logs.includes('暖白背景')&&
      !/Bearer |[?&]token=|Cookie:|aitohumanize\.com/.test(logs),'日志含敏感内容')
    check(query(`SELECT count(DISTINCT employee_id) FROM app.audit_event WHERE reason_code=50301 AND
      object_id IN (SELECT public_id::text FROM app.asset WHERE asset_id=812)`)==='2','文件异常缺少审计')
    console.log('双账号同号文件断开时本人返回 503、另一人仍可用，恢复后摘要一致，双向错误审计和日志脱敏通过')
    const after=compare(prefix)
    if(snapshotVersion>=6)check(after.chat_usage.sha===reference.chat_usage.sha,'演练改变了对话用量')
    for(const name of ['image_task','image_attempt','image_quota','asset','memory_version','memory_withdrawal',
      ...(snapshotVersion>=11?['image_reference','image_quality']:[])]){
      check(after[name].sha===reference[name].sha,'演练改变了受保护内容')
    }
    console.log('A、B 轮流停用，另一人正常，重启后禁用仍有效，重新启用后旧会话继续被拒绝。无新增提交。')
  }finally{
    if(prefix.length)run('down','--volumes','--timeout','6')
    rmSync(work,{recursive:true,force:true})
  }
}
if(import.meta.main)drill().catch(e=>{
  console.error('未通过，阶段',stage,e instanceof Error?e.message:'未知错误')
  process.exitCode=1
})
