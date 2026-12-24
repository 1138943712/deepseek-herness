/** 仅在无对外端口的恢复副本中从回环地址访问。凭据、会话和被测编号均只从管道接收。 */
import { request } from 'node:http'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

type FileRow={id:string; publicId:string; hash:string; size:number}
type Probe={
  login:{username:string;password:string}; cookie?:string; action:'verify'|'stale'|'outage'|'denied'|'missing'
  marker:string
  mine:FileRow[]; foreign:string[]; task:string; otherTask:string; foreignAsset:string; memory:string
}
const input:Probe=JSON.parse(readFileSync(0,'utf8'))
const slot=process.env.PILOT_SLOT
assert.ok(slot==='a'||slot==='b')
const host=slot==='a'?'127.0.0.1:18681':'localhost:18682'
const url='http://'+host
let cookie=input.cookie??''
let csrf=''
async function call(path:string,status=200,body?:object) {
  const raw=body?JSON.stringify(body):''
  const headers:Record<string,string>={Host:host,Origin:url,Cookie:cookie}
  if(raw)Object.assign(headers,{'Content-Type':'application/json','X-CSRF-Token':csrf,'Content-Length':String(Buffer.byteLength(raw))})
  const reply=await new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:8080,path,method:raw?'POST':'GET',headers,signal:AbortSignal.timeout(12000)},resolve)
    req.on('error',reject)
    req.end(raw)
  })
  const chunks:Buffer[]=[]
  for await(const part of reply)chunks.push(part)
  assert.equal(reply.statusCode,status)
  if(reply.headers['set-cookie'])cookie=reply.headers['set-cookie'][0].split(';')[0]
  const bytes=Buffer.concat(chunks)
  if(status>=400) {
    assert.ok(!bytes.includes(input.marker))
    assert.ok(reply.headers['x-request-id'])
  }
  return bytes
}
async function api(path:string,code=200,body?:object) {
  const data=JSON.parse((await call('/api/v1/'+path,code===200?200:Math.floor(code/100),body)).toString())
  assert.deepEqual(Object.keys(data).sort(),['code','data','message'])
  assert.equal(data.code,code)
  if(code!==200)assert.equal(data.data,null)
  return data.data
}
async function verify(){
  if(input.action==='stale'||input.action==='outage'){
    assert.ok(cookie)
    await api('assets/812?probe='+input.marker,input.action==='outage'?50301:40101)
    return
  }
  if(input.action==='missing'){
    const selected=input.mine.find(file=>file.id==='812')
    assert.ok(selected&&cookie)
    await api('files/'+selected.publicId+'/download',50301)
    return
  }
  await api('assets/812',40101)
  await api('memories',40101)
  await api('image-tasks/'+input.task,40101)
  csrf=(await api('session')).csrf
  await api('login',input.action==='denied'?40101:200,input.login)
  if(input.action==='denied')return
  assert.equal((await api('session')).username,input.login.username)
  await api('assets?pageNum='+input.marker,40001)
  assert.match((await call('/')).toString(),/<html/i)
  assert.equal((await api('image-tasks/mode')).executionModeCode,10)
  assert.equal((await api('image-tasks/'+input.task)).resultCode,10)
  const rules=await api('memories?pageNum=1&pageSize=100')
  assert.ok(rules.list.some((row:{ruleText:string})=>row.ruleText===input.memory))
  assert.ok(!rules.list.some((row:{ruleText:string})=>row.ruleText===(slot==='a'?'暖白背景':'浅灰背景')))
  for(const item of input.mine){
    const info=await api('assets/'+item.id)
    assert.equal(info.publicId,item.publicId)
    const bytes=await call('/api/v1/files/'+item.publicId+'/download')
    assert.equal(bytes.length,item.size)
    assert.equal(createHash('sha256').update(bytes).digest('hex'),item.hash)
  }
  await api('assets/'+input.foreignAsset,40401)
  await api('image-tasks/'+input.otherTask,40401)
  for(const file of input.foreign){
    for(const path of ['preview','thumbnail','download'])await api('files/'+file+'/'+path,40401)
  }
  assert.match(cookie,/^pilot_sid_[ab]=[a-zA-Z0-9_-]{43}$/)
  // 输出只由父进程读取来复测撤权或重启。绝不写入报告或日志。
  process.stdout.write(cookie)
}
await verify().catch(e=>{
  console.error('恢复副本访问检查失败',e.name,Number.isInteger(e.actual)?e.actual:'',Number.isInteger(e.expected)?e.expected:'')
  process.exitCode=1
})
