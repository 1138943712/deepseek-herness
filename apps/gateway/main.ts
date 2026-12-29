import { centerRequest } from './work-center.ts'
import { centerPath } from '../../packages/contracts/work-center.ts'
import { handleToolRpc, mcpPath } from './tool-mcp.ts'
import { rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { BindingSlot, Reason } from '../../packages/contracts/enums.ts'
import { authPaths, pilotOrigin } from '../../packages/contracts/session.ts'
import { agentReceiptsPath } from '../../packages/contracts/agent-source.ts'
import { readAgentReceipts, stopAgentReceipt } from './agent-display.ts'
import { handleAssets } from './assets.ts'
import { memoryRequest, readInput } from './memory-api.ts'
import { readDeepSeek } from './deepseek.ts'
import { serveMemory } from './memory-bridge.ts'
import { imageApi } from './image-api.ts'
import { startImages } from './image-runner.ts'
import { createAuth } from './auth.ts'
import { createGateway, prefix, reply } from './http.ts'
import { createRelay } from './relay.ts'
import { createStore, Rejected } from './store.ts'
import { startReports } from '../pilot/monitor.ts'
import { jobSnapshot } from './monitor.ts'

const slot = process.env.PILOT_SLOT
if (slot !== 'a' && slot !== 'b') throw Error('工作区未绑定')
const db = createStore(slot === 'a' ? BindingSlot.A : BindingSlot.B)
const relay = createRelay(pilotOrigin)
const auth = createAuth(slot, db, relay.revoke)
const keys = readDeepSeek()
const images = imageApi(db,startImages(db))

async function serve(req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) {
  const path = url.pathname
  const api = path.startsWith(prefix)
  const session = await auth.read(req, path !== authPaths.session && path !== agentReceiptsPath)
  if (path === authPaths.login && req.method === 'POST') {
    auth.requireCsrf(req, session)
    await auth.login(req,res,requestId)
    return reply(res,null,'登录成功')
  }
  if (!session) throw new Rejected()
  if (path === authPaths.session && req.method === 'GET') {
    return reply(res,auth.describe(session,!!keys.chat),'已检查登录状态')
  }
  if (!api) {
    // 原生接口保持 Harness 的协议，企业路由仅在 /api/v1 下提供。
    if (/^\/api\/v[0-9]+(?:\/|$)/.test(path)) throw new Rejected(Reason.NotFound)
    return relay.http(req,res,session)
  }
  // 浏览器带上当前页的令牌，旧标签页不能凭新账号的 Cookie 读取数据。
  if (req.method !== 'GET' || req.headers['x-csrf-token'] || path === agentReceiptsPath) auth.requireCsrf(req,session)
  if (path.startsWith(centerPath+'/')) {
    auth.requireCsrf(req,session)
    if(!await session.valid()) throw new Rejected()
    const data=await centerRequest(req,url,db,session,requestId,memoryServer.cancelAgent)
    return reply(res,data,req.method==='GET'?'查询成功':'已更新个人任务')
  }
  if (path === mcpPath) {
    if(url.search) throw new Rejected(Reason.InvalidField)
    return handleToolRpc(req,res,db,session)
  }
  if (path === agentReceiptsPath && req.method === 'GET') return readAgentReceipts(res,url,session,db)
  if (path === agentReceiptsPath+'/stop' && req.method === 'POST') {
    if(url.search) throw new Rejected(Reason.InvalidField)
    await stopAgentReceipt(await readInput(req),session,db,memoryServer.cancelAgent)
    return reply(res,null,'本轮任务已停止')
  }
  if (/^\/api\/v1\/image-tasks(?:\/|$)/.test(path)) {
    if (!await session.valid()) throw new Rejected()
    return images.handle(req,res,url,session)
  }
  if (/^\/api\/v1\/memories(?:\/|$)/.test(path)) {
    const result=await memoryRequest(req,url,db,session,requestId)
    return reply(res,result.data,result.message)
  }
  if (path === authPaths.logout && req.method === 'POST') {
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0) throw new Rejected(Reason.InvalidField)
    await auth.logout(session,res,requestId)
    return reply(res,null,'已退出登录')
  }
  if (/^\/api\/v1\/(?:assets|files)(?:\/|$)/.test(path)) {
    return handleAssets(req,res,url,{
      employeeId:session.employeeId,requestId,
      transaction: async run => {
        if (!await session.valid()) throw new Rejected()
        return db.transaction(session,run)
      },
    })
  }
  throw new Rejected(Reason.NotFound)
}

const server = createGateway(serve, async (req, socket, head) => {
  const session = await auth.read(req,true)
  if (!session) throw new Rejected()
  await relay.upgrade(req,socket,head,session)
})
await db.current()
startReports('gateway', () => jobSnapshot(db))
const memoryServer=serveMemory(db,images,keys)
// 工作区服务仅通过各自的 Unix 套接字接受统一入口的请求。
const socket = '/run/entry/entry.sock'
process.umask(0o077)
rmSync(socket, { force: true })
server.listen(socket,()=>console.log('本机工作区服务已就绪',slot))
