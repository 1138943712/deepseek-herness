import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { createPortalServer } from '../../apps/gateway/entry.ts'
import type { AdminStore } from '../../apps/gateway/agent-settings.ts'
import { connectorsPath,type ConnectorList } from '../../packages/contracts/connectors.ts'
import { authPaths,pilotOrigin } from '../../packages/contracts/session.ts'
import { Reason } from '../../packages/contracts/enums.ts'

test('外接只读工具只允许本机管理员发现、启停，不接受口令、员工号、未知字段或陈旧版本',async t=>{
  const unused=async()=>assert.fail('不得访问其他管理接口')
  const audit:number[]=[]
  let reads=0,writes=0,invalid=false
  const initial={configVersion:1,manifestHash:'a'.repeat(64),enabled:['sales']}
  const data:ConnectorList={...initial,enabled:[],items:[
    {id:'sales',label:'销售汇总',typeCode:10,slots:[10],columns:['金额'],timeoutMs:500},
  ]}
  const db:AdminStore={
    async verify(password){return password==='synthetic-only'},
    async audit(_id,_action,outcome){audit.push(outcome)},
    read:unused,save:unused,policy:unused,savePolicy:unused,costs:unused,overview:unused,deliveries:unused,
    async connectors(_id,change) {
      if(change) {
        if(data.configVersion!==change.configVersion) return
        assert.deepEqual(change,initial)
        data.enabled=change.enabled
        writes++
        data.configVersion++
      } else reads++
      return invalid?{...data,privateField:'private'}:data
    },
    async close(){return},
  }
  const server=createPortalServer(undefined,pilotOrigin,db)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const address=server.address()
  assert.ok(address && typeof address==='object')
  const {port}=address
  const headers={Host:new URL(pilotOrigin).host,Origin:pilotOrigin,Cookie:'','X-CSRF-Token':'','Content-Type':'application/json'}
  async function check(expected:number,method='GET',body?:object,path:string=connectorsPath) {
    const result=await new Promise<string>((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port,method,path,headers,signal:AbortSignal.timeout(5000)},res=>{
        const cookie=res.headers['set-cookie']?.[0].split(';')[0]
        if(cookie) headers.Cookie=cookie
        let text=''
        res.on('data',chunk=>text+=chunk)
        res.on('end',()=>resolve(text))
      })
      req.on('error',reject)
      req.end(body?JSON.stringify(body):undefined)
    })
    const json=JSON.parse(result)
    assert.deepEqual(Object.keys(json).sort(),['code','data','message'])
    assert.equal(json.code,expected)
    if(expected!==200) assert.equal(json.data,null)
    return json.data
  }
  await check(Reason.Unauthenticated)
  headers['X-CSRF-Token']=(await check(200,'GET',undefined,authPaths.session)).csrf
  await check(200,'POST',{username:'admin',password:'synthetic-only'},authPaths.login)
  await check(Reason.Forbidden)
  await check(Reason.Forbidden,'PATCH',initial)
  headers['X-CSRF-Token']=(await check(200,'GET',undefined,authPaths.session)).csrf
  await check(Reason.InvalidField,'POST',initial)
  await check(Reason.InvalidField,'GET',undefined,connectorsPath+'?employeeId=101')
  for(const extra of [{employeeId:101},{url:'https://example.com/'},{token:'test'},{enabled:['sales','sales']},
    {enabled:'sales'},{manifestHash:'invalid'},{configVersion:'1'}])
    await check(Reason.InvalidField,'PATCH',{...initial,...extra})
  assert.equal(reads,0)
  assert.equal(writes,0)
  assert.deepEqual(await check(200),data)
  assert.deepEqual(await check(200,'PATCH',initial),{...data,configVersion:2,enabled:['sales']})
  await check(Reason.StaleVersion,'PATCH',initial)
  assert.equal(writes,1)
  assert.equal(reads,1)
  invalid=true
  await check(Reason.Unavailable)
  assert.ok(audit.length>=10)
})
