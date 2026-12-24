/** 只为本机双账号试点创建离线恢复点。无覆盖或原地恢复入口。 */
import { spawnSync } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { readPolicy } from '../apps/gateway/image-policy.ts'

export const primary = 'dsh-enterprise-pilot'
export const volumes = ['home-a','home-b','assets-a','assets-b','ledger-a','ledger-b'] as const
const services = ['entry-a','entry-b','worker','web-a','web-b']
const secrets = ['db_admin','db_app','db_worker','test-account-root','memory_a','memory_b','login_a','login_b','deepseek.env','grsai.env']
const storage = '.local/checkpoints'
const keyring = '.local/checkpoint-keys'
const digest = (data:Buffer|string) => createHash('sha256').update(data).digest('hex')
export function check(ok:unknown, about:string):asserts ok {
  if (!ok) throw Error(about)
}
export function execute(command:string, args:string[], input?:Buffer|string, cwd=process.cwd()) {
  // 不传播子进程的回显、SQL、明文凭据或原始请求。
  const r=spawnSync(command,args,{cwd,input,timeout:180000,maxBuffer:96*1024*1024,stdio:['pipe','pipe','pipe']})
  check(!r.error && r.status===0,command+' '+(command==='docker' ? args[0] : '')+' 未完成，退出码 '+String(r.status))
  return r.stdout
}
export const docker=(...args:string[])=>execute('docker',args).toString().trim()
export const live=['compose','-p',primary,'-f','compose.yaml']
const query=['exec','-T','db','psql','-X','-qAt','-U','postgres','-d','pilot','-v','ON_ERROR_STOP=1','-c']
export const sql=(prefix:string[],statement:string)=>docker(...prefix,...query,statement)
export function seal(plain:Buffer,key:Buffer,id:string) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from('pilot-v1/'+id))
  const data=Buffer.concat([cipher.update(plain),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),data])
}
export function unseal(sealed:Buffer,key:Buffer,id:string) {
  const decipher=createDecipheriv('aes-256-gcm',key,sealed.subarray(0,12))
  decipher.setAAD(Buffer.from('pilot-v1/'+id))
  decipher.setAuthTag(sealed.subarray(12,28))
  return Buffer.concat([decipher.update(sealed.subarray(28)),decipher.final()])
}
function secure(path:string,dir=false) {
  const stat=lstatSync(path)
  check((dir ? stat.isDirectory() : stat.isFile() && stat.nlink===1) && stat.uid===process.getuid?.() &&
    !(stat.mode&0o077),'私有目录或文件状态不安全')
}
function config() {
  secure('.local/enterprise',true)
  const result:Record<string,string>={}
  for(const name of secrets) {
    const path='.local/enterprise/'+name
    secure(path)
    result[name]=readFileSync(path).toString('base64')
  }
  check(readPolicy('.local/enterprise/grsai.env').mode===10,'必须先关闭真实生图')
  check(parseEnv(Buffer.from(result['deepseek.env'],'base64').toString()).DEEPSEEK_MEMORY_ENABLED!==undefined,'缺少复核配置')
  return result
}
// 试点库较小。每个表对完整行排序后在库内归并，仅导出总数和摘要。防止只比较行数遗漏替换与撤权。
export function fingerprint(prefix:string[]) {
  const tables=['schema_migration','employee_binding','asset','asset_check','audit_event',
    'memory_event','memory_evidence','memory_review','memory_usage','memory_use','memory_version','memory_withdrawal',
    'image_attempt','image_task','image_evidence','image_quota']
  const statements=tables.map(table=>"SELECT '"+table+"',count(*),encode(sha256(convert_to("+
    "coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),'[]'::jsonb)::text,'UTF8')),'hex') FROM app."+table+" t")
  const lines=sql(prefix,"SET timezone='UTC';"+statements.join(' UNION ALL ')).split('\n').sort()
  check(lines.length===tables.length,'业务表不完整')
  return Object.fromEntries(lines.map(line=>{
    const [name,count,sha]=line.split('|')
    check(tables.includes(name)&&/^\d+$/.test(count)&&/^[a-f0-9]{64}$/.test(sha),'快照校验异常')
    return [name,{count:Number(count),sha}]
  })) as Record<string,{count:number;sha:string}>
}
export function idle(prefix:string[]) {
  const status=sql(prefix,`SELECT current_setting('server_version_num')::int/10000=18
    AND (SELECT array_agg(version_no ORDER BY version_no)::int[] FROM app.schema_migration)=ARRAY[1,2,3,4,5]
    AND (SELECT count(*) FROM app.employee_binding WHERE (employee_id,slot_code) IN ((101,10),(102,20)))=2
    AND NOT EXISTS(SELECT FROM app.image_task WHERE stage_code<>50)
    AND NOT EXISTS(SELECT FROM app.memory_review WHERE payload IS NOT NULL)
    AND NOT EXISTS(SELECT FROM app.asset_check WHERE checked_at IS NULL AND frozen_at IS NULL)`)
  check(status==='t','核对数据库版本、绑定或在途业务，禁止带着未决任务切换')
}
type Entry = {body:string;sha:string}
interface Bundle {
  id:string; created:string; expires:string; revision:string; platform:string; config:ReturnType<typeof config>
  tables:ReturnType<typeof fingerprint>; parts:Record<string,Entry>; images:Record<string,string>
}
export function readPart(bundle:Bundle,name:string) {
  const part=bundle.parts[name]
  const bytes=Buffer.from(part.body,'base64')
  check(bytes.length>0 && digest(bytes)===part.sha,'恢复文件摘要异常')
  return bytes
}
export function loadPoint(id:string) {
  check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),'恢复点格式错误')
  const file=storage+'/'+id+'.sealed'
  const key=keyring+'/'+id+'.key'
  for(const path of ['.local',storage,keyring])secure(path,true)
  secure(file)
  secure(key)
  const bundle:Bundle=JSON.parse(unseal(readFileSync(file),readFileSync(key),id).toString())
  check(bundle.id===id && Date.parse(bundle.expires)>Date.now(),'恢复点过期或编号不符')
  for(const part of ['db',...volumes])readPart(bundle,part)
  for(const name of secrets)check(bundle.config[name],'配置缺失')
  return bundle
}
function snapshot() {
  process.umask(0o077)
  secure('.local',true)
  for(const dir of [storage,keyring]){
    mkdirSync(dir,{mode:0o700,recursive:true})
    secure(dir,true)
  }
  const id=randomUUID()
  const cfg=config()
  const initial=docker(...live,'ps','--services','--status','running').split('\n').sort()
  check(initial.join()===['db',...services].sort().join(),'需要完整运行的本机试点')
  const images:Record<string,string>={}
  for(const service of initial){
    const container=docker(...live,'ps','-q',service)
    const [base,dir]=docker('inspect',container,'--format','{{.Image}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}').split('|')
    check(dir===process.cwd() && /^sha256:[a-f0-9]{64}$/.test(base),'容器来源不符')
    images[service]=base
  }
  for(const volume of volumes) {
    const owner=(volume.startsWith('home')?'web-':'entry-')+volume.slice(-1)
    const mounts=JSON.parse(docker('inspect',docker(...live,'ps','-q',owner),'--format','{{json .Mounts}}'))
    const target=volume.startsWith('home')?'/home/node':volume.startsWith('ledger')?'/opt/image-ledger':'/opt/private-assets'
    check(mounts.some((m:{Name:string;Destination:string})=>m.Name===primary+'_'+volume&&m.Destination===target),'挂载不符')
  }
  idle(live)
  const start=Date.now()
  try {
    docker(...live,'stop',...services)
    check(docker(...live,'ps','--status','running','--services')==='db','未停写')
    idle(live)
    const created=new Date()
    const tables=fingerprint(live)
    const parts:Record<string,Entry>={}
    const add=(name:string,data:Buffer)=>{
      check(data.length>0,'快照为空')
      parts[name]={body:data.toString('base64'),sha:digest(data)}
    }
    add('db',execute('docker',[...live,'exec','-T','db','pg_dump','-U','postgres','-Fc','-d','pilot']))
    for(const name of volumes) {
      add(name,execute('docker',['run','--rm','--pull=never','--network','none','--read-only','--cap-drop=ALL',
        '--user','1000:1000','-v',primary+'_'+name+':/data:ro','--entrypoint','tar',images['entry-a'],'-cf','-','-C','/data','.']))
    }
    check(JSON.stringify(tables)===JSON.stringify(fingerprint(live)) && JSON.stringify(cfg)===JSON.stringify(config()),'备份期间数据变化')
    const bundle:Bundle={id,created:created.toISOString(),expires:new Date(+created+7*86400000).toISOString(),
      revision:execute('git',['rev-parse','HEAD']).toString().trim(),platform:process.arch,images,config:cfg,tables,parts}
    const key=randomBytes(32)
    const options={mode:0o600,flag:'wx',flush:true}
    writeFileSync(keyring+'/'+id+'.key',key,options)
    writeFileSync(storage+'/'+id+'.sealed',seal(Buffer.from(JSON.stringify(bundle)),key,id),options)
    loadPoint(id)
    console.log('恢复点',id,bundle.created,'到期',bundle.expires,'业务表',Object.keys(tables).length,'卷',volumes.length)
  } finally {
    // 只启动原有容器，避免因标签变化在备份期间隐式升级。
    docker(...live,'start','--wait','--wait-timeout','120',...services)
    console.log('原服务重新就绪，用时秒',Math.ceil((Date.now()-start)/1000))
  }
}
if(import.meta.main) {
  check(process.argv.length===3 && process.argv[2]==='--pause-and-backup','需显式指定 --pause-and-backup')
  snapshot()
}
