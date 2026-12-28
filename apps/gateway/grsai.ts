import { request, type RequestOptions } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import sharp from 'sharp'
import { archiveBytes, pngLimits, validDimensions } from '../../packages/contracts/assets.ts'
import { imageModel, type ImageRequest } from '../../packages/contracts/image.ts'
import { isAspectRatio, maxReferences } from '../../packages/contracts/image-options.ts'

export type GrsaiNode = 'grsaiapi.com' | 'grsai.dakka.com.cn'
export const isGrsaiNode = (value: unknown): value is GrsaiNode =>
  value === 'grsaiapi.com' || value === 'grsai.dakka.com.cn'

/** 适配器内部回执。原单号保留原文，url 仅供受控下载，禁止整体写日志或返回浏览器。 */
export interface GrsaiReceipt {
  id: string | null
  status: 'running' | 'succeeded' | 'failed' | 'violation' | 'unknown' | 'not-sent'
  progress: number | null
  url: string | null
  credits: number | null
  cost: null // 原生异步接口只定义积分，不能据此推算实际付款金额。
}

interface Reply extends AsyncIterable<unknown> {
  statusCode?: number
  headers: IncomingHttpHeaders
  destroy(): void
}
type Transport = (url: URL, options: RequestOptions, body?: string) => Promise<Reply>
class BeforeHandshake extends Error {}

// 单次独立 HTTPS 连接，不跟随重定向，不让客户端在收到异常状态后自动重放付费请求。
const send: Transport = (url, options, body) => new Promise((resolve, reject) => {
  const req = request(url, options, resolve)
  // 独立 TLS 连接未完成握手时，HTTP 请求尚未发出。握手后的断线仍须保留原单核对。
  let connected = false
  req.once('socket', socket => socket.once('secureConnect', () => { connected = true }))
  req.once('error', error => reject(connected ? error : new BeforeHandshake()))
  req.end(body)
})

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(id)
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

const unknown = (): GrsaiReceipt => ({
  id: null, status: 'unknown', progress: null, url: null, credits: null, cost: null,
})

/** 按 Grsai 原生协议解包。查无记录、异号、协议变化都不能判为失败或未计费。 */
function receipt(statusCode: number, data: unknown, expectedId?: string): GrsaiReceipt {
  if (!record(data) || !validId(data.id) || expectedId !== undefined && data.id !== expectedId) return unknown()
  const { id, status, usage, results } = data
  if (statusCode === 400 && status !== 'failed' && status !== 'violation') return unknown()
  const progress = count(data.progress)
  const result: GrsaiReceipt = {
    ...unknown(), id, progress: progress !== null && progress <= 100 ? progress : null,
    credits: record(usage) ? count(usage.credits) : null,
  }
  if (status === 'running' || status === 'failed' || status === 'violation') return { ...result, status }
  if (status !== 'succeeded' || !Array.isArray(results) || results.length !== 1) return result
  const item: unknown = results[0]
  if (!record(item) || typeof item.url !== 'string' || !item.url.trim() || item.url.length > 4096) return result
  return { ...result, status, url: item.url }
}

async function parse(response: Reply, expectedId?: string): Promise<GrsaiReceipt> {
  const limit = 64 * 1024
  try {
    const { statusCode, headers } = response
    const length = headers['content-length']
    if (statusCode !== 200 && statusCode !== 400 || Number(length) > limit
      || headers['content-encoding'] && headers['content-encoding'] !== 'identity') return unknown()
    const parts: Buffer[] = []
    let size = 0
    for await (const part of response) {
      if (!Buffer.isBuffer(part) || part.length > limit - size) return unknown()
      parts.push(part)
      size += part.length
    }
    if (length !== undefined && Number(length) !== size) return unknown()
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size)))
    return receipt(statusCode, data, expectedId)
  } finally {
    response.destroy()
  }
}

/** 只接收已获准的 PNG。重编码副本清除 EXIF、定位、注释等元数据，绝不把私有文件链接发给服务商。 */
async function cleanReference(reference: Buffer): Promise<string> {
  if (!Buffer.isBuffer(reference) || reference.length > archiveBytes
    || !reference.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('参考图无效')
  const input = sharp(reference, { failOn: 'warning', limitInputPixels: pngLimits.pixels }).timeout({ seconds: 5 })
  const meta = await input.metadata()
  if (meta.format !== 'png' || (meta.pages ?? 1) !== 1 || !validDimensions(meta.width, meta.height)) {
    throw new Error('参考图无效')
  }
  const bytes = await input.autoOrient().png().toBuffer()
  if (bytes.length > archiveBytes) throw new Error('参考图超限')
  return 'data:image/png;base64,' + bytes.toString('base64')
}

/** 由后台绑定原账号及节点。submit 只允许持有已提交发送权的进程调用一次，query 只核对原单。 */
export function createGrsai(apiKey: string, node: GrsaiNode = 'grsaiapi.com', transport: Transport = send) {
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,512}$/u.test(apiKey)
    || !isGrsaiNode(node)) throw new Error('生图服务配置无效')
  const base = 'https://' + node + '/v1/api/'
  async function call(path: string, body?: string, expectedId?: string): Promise<GrsaiReceipt> {
    const headers = {
      Authorization: 'Bearer ' + apiKey, Accept: 'application/json', 'Accept-Encoding': 'identity',
      ...body ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {},
    }
    try {
      const response = await transport(new URL(path, base), {
        method: body ? 'POST' : 'GET', agent: false, headers, signal: AbortSignal.timeout(body ? 30_000 : 12_000),
      }, body)
      return await parse(response, expectedId)
    } catch (error) {
      if (body && error instanceof BeforeHandshake) return { ...unknown(), status: 'not-sent' }
      // 异常可能含敏感参数，且连接失败不足以证明服务商未受理。
      return unknown()
    }
  }
  return {
    async submit(input: ImageRequest): Promise<GrsaiReceipt> {
      const { model, prompt, aspectRatio, reference, additionalReferences = [] } = input
      if (model !== imageModel || !isAspectRatio(aspectRatio) || typeof prompt !== 'string'
        || !prompt.trim() || prompt.length > 4096 || !Array.isArray(additionalReferences)
        || additionalReferences.length >= maxReferences || (additionalReferences.length && reference === undefined))
        throw new Error('生图参数无效')
      // 串行清理，避免同时解码多幅大图。任意一张不合格都在发单前终止。
      const images: string[] = []
      if (reference !== undefined) {
        for (const file of [reference, ...additionalReferences]) images.push(await cleanReference(file))
      }
      return call('generate', JSON.stringify({
        model, prompt, aspectRatio: aspectRatio === '1:1' ? '1024x1024' : aspectRatio,
        replyType: 'async', outputFormat: 'png', images: images.length ? images : undefined,
      }))
    },
    async query(id: string): Promise<GrsaiReceipt> {
      if (!validId(id)) throw new Error('生图任务编号无效')
      return call('result?id=' + encodeURIComponent(id), undefined, id)
    },
  }
}
