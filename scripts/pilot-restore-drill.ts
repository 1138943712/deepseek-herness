/** 本机阶段五。唯一写入目标是随机命名的隔离项目。只读对照现有库的授权、撤回、原单和卷外名额。 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { credentials } from './enterprise.ts'
import { check, docker, execute, fingerprint, idle, live, loadPoint, readPart, sql, volumes } from './pilot-backup.ts'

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
function isolatedConfig(work:string) {
  const config=JSON.parse(docker(...live,'config','--format','json'))
  // 重新分配所有命名资源。禁止发布端口、继承外部网络、复用原卷或真实配置。
  const remap=(src:object,body:(name:string)=>object)=>Object.fromEntries(Object.keys(src).map(name=>[name,body(name)]))
  const services=config.services
  check(Object.keys(services).sort().join()==='db,entry-a,entry-b,migrate,web-a,web-b,worker','未知服务')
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
      check(/^(?:db_(?:admin|app|worker)|login_[ab]|memory_[ab]|deepseek|grsai)$/.test(key),'未知凭据')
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
  const compareV5=!Object.hasOwn(point.tables,'chat_usage')
  const compare=(target:string[])=>fingerprint(target,compareV5)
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
    execute('docker',[...prefix,'exec','-T','db','pg_restore','--single-transaction','--exit-on-error','-U','postgres','-d','pilot'],readPart(point,'db'))
    stage='核对表、权限与迁移'
    check(JSON.stringify(fingerprint(prefix))===JSON.stringify(point.tables),'还原内容不一致')
    idle(prefix)
    run('run','--rm','-T','--no-deps','migrate')
    fresh(point.tables,compare(prefix))
    check(query('SELECT app.prune_memory()')==='0','发现需清理的过期记忆，隔离等待复核')
    console.log('恢复',Object.keys(point.tables).length,'张表并逐表核对行数和摘要，v6 迁移检查通过')
    for(const name of volumes){
      stage='还原和比对 '+name
      const target=name.startsWith('home')?'/home/node':name.startsWith('assets')?'/opt/private-assets':'/opt/image-ledger'
      const service=(name.startsWith('home')?'web-':'entry-')+name.slice(-1)
      for(const option of ['-xf','-df']){
        execute('docker',[...prefix,'run','--rm','--no-deps','-T','--entrypoint','tar',service,option,'-','-C',target],readPart(point,name))
      }
    }
    stage='独立账本与绑定核对'
    const attempts=JSON.parse(query(`SELECT json_agg(q) FROM (
      SELECT t.employee_id AS owner,t.task_id AS task,t.event_key AS event,t.model_id AS model,
      a.batch_id AS batch,a.attempt_id AS attempt,a.request_digest AS request
      FROM app.image_attempt a JOIN app.image_task t USING(employee_id,task_id)
      WHERE a.batch_id IS NOT NULL AND a.provider_task_id IS NOT NULL AND t.execution_mode_code=20
      AND t.stage_code=50 AND t.result_code=10 ORDER BY 1) q`))
    check(attempts?.length===2,'本演练依赖已经完成的两个真实样例')
    for(const [index,slot] of slots.entries()){
      const file='/opt/image-ledger/R0'+(index+1)
      const actual=run('run','--rm','--no-deps','-T','--entrypoint','cat','entry-'+slot,file)
      check(actual===docker(...live,'exec','-T','entry-'+slot,'cat',file),'恢复点之后的限发记录不一致')
      const record=JSON.parse(actual)
      const {owner,...expected}=attempts[index]
      check(owner===employee[slot] && record.name==='R0'+(index+1) &&
        Object.entries(expected).every(([k,v])=>record[k]===v),'真实任务和独立账本不一致')
    }
    check(query('SELECT count(*) FROM app.employee_binding WHERE status_code=10')==='2','存在已撤销绑定，保持停用')
    fresh(compare(prefix),compare(live))
    console.log('6 个卷逐一比对通过，两笔原单与独立限发记录一致')
    stage='启动还原后的 Web 和企业入口'
    up('web-a','web-b')
    up('entry-a','entry-b')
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
      const task=(key:Slot)=>attempts.find((a:{owner:number})=>a.owner===employee[key]).task
      const data={login:account(slot),action,cookie,marker,mine:files[slot],foreign:files[other].map(row=>row.publicId),
        task:task(slot),otherTask:task(other),foreignAsset:slot==='a'?'814':'813',memory:slot==='a'?'浅灰背景':'暖白背景'}
      return execute('docker',[...prefix,'exec','-T','entry-'+slot,'node','--input-type=module-typescript','-e',source],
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
    if(!compareV5)check(after.chat_usage.sha===reference.chat_usage.sha,'演练改变了对话用量')
    for(const name of ['image_task','image_attempt','image_quota','asset','memory_version','memory_withdrawal']){
      check(after[name].sha===reference[name].sha,'演练改变了受保护内容')
    }
    console.log('A、B 轮流停用，另一人正常，重启后禁用仍有效，重新启用后旧会话继续被拒绝。无新增提交。')
  }finally{
    if(prefix.length)run('down','--volumes','--timeout','6')
    rmSync(work,{recursive:true,force:true})
  }
}
drill().catch(e=>{
  console.error('未通过，阶段',stage,e instanceof Error?e.message:'未知错误')
  process.exitCode=1
})
