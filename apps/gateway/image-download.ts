import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { request, type RequestOptions } from 'node:https'
import { BlockList, isIPv4 } from 'node:net'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { pngLimits, validDimensions } from '../../packages/contracts/assets.ts'

const maxBytes = 8 * 1024 * 1024
// 仅使用已认证原单返回的 HTTPS 域名，不依赖服务商的存储节点名单。
const publicName = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/u
const localName = /\.(?:localhost|local|internal|invalid|test|home|onion|arpa)$/u
const blocked = new BlockList()
// 仅直连公网 IPv4。排除回环、私网、运营商共享、链路本地、云平台保留、测试、组播与保留网段。
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['168.63.129.16', 32],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(address, prefix)

interface Download extends AsyncIterable<unknown> {
  statusCode?: number
  headers: IncomingHttpHeaders
  socket: { remoteAddress?: string }
  destroy(): void
}

type Transport = (options: RequestOptions) => Promise<Download>
const connect: Transport = options => new Promise((resolve, reject) => {
  const req = request(options, resolve)
  req.once('error', reject)
  req.end()
})

async function resolve(hostname: string) {
  return (await lookup(hostname, { family: 4, all: true })).map(entry => entry.address)
}

const invalid = new Error('图片未通过归档校验')
const signature = Buffer.from('89504e470d0a1a0a', 'hex')

// 保留 PNG 原像素和调色板，不把 EXIF、文本、私有块或动画带入成品。先验 CRC 再解码。
function stripMetadata(data: Buffer) {
  if (data.length < 45 || !data.subarray(0, 8).equals(signature) || data.readUInt32BE(8) !== 13
    || data.toString('latin1', 12, 16) !== 'IHDR') throw invalid
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  if (!validDimensions(width, height)) throw invalid
  const kept: Buffer[] = [signature]
  for (let offset = 8; offset + 12 <= data.length;) {
    const size = data.readUInt32BE(offset)
    const end = offset + size + 12
    const kind = data.toString('latin1', offset + 4, offset + 8)
    if (end > data.length || !/^[a-zA-Z]{4}$/u.test(kind) || ['acTL', 'fcTL', 'fdAT'].includes(kind)
      || crc32(data.subarray(offset + 4, end - 4)) !== data.readUInt32BE(end - 4)) throw invalid
    if (['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'sRGB', 'pHYs'].includes(kind)) {
      if (kept.length >= 8192) throw invalid
      kept.push(data.subarray(offset, end))
    } else if (kind[0] === kind[0].toUpperCase()) throw invalid
    if (kind === 'IEND') {
      if (size !== 0 || end !== data.length) throw invalid
      return { bytes: Buffer.concat(kept), width, height }
    }
    offset = end
  }
  throw invalid
}

async function read(response: Download, address: string, kind: 'png' | 'dns') {
  try {
    const { headers, statusCode, socket } = response
    const length = headers['content-length']
    const mime = headers['content-type']?.split(';')[0].trim().toLowerCase()
    const limit = kind === 'png' ? maxBytes : 16 * 1024
    if (socket.remoteAddress !== address || statusCode !== 200 || headers['content-range']
      || headers['content-encoding'] && headers['content-encoding'] !== 'identity'
      || kind === 'png' && mime && mime !== 'image/png' && mime !== 'application/octet-stream'
      || kind === 'dns' && mime !== 'application/dns-json'
      || length !== undefined && (!/^[0-9]+$/u.test(length) || Number(length) > limit)) throw invalid
    let size = 0
    const parts: Buffer[] = []
    for await (const part of response) {
      if (!Buffer.isBuffer(part) || part.length > limit - size || parts.length >= 16_384) throw invalid
      size += part.length
      parts.push(part)
    }
    if (length !== undefined && size !== Number(length)) throw invalid
    return Buffer.concat(parts, size)
  } finally {
    response.destroy()
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// 本机网络可能为所有域名分配 198.18/15 虚拟地址。只把公共域名发给固定的 DoH 地址，
// 不发送路径、查询参数、原单号或密钥。拒绝截断、混合来源、别名和非 A 记录。
async function publicAnswers(hostname: string, transport: Transport, signal: AbortSignal) {
  const resolver = '1.1.1.1'
  const servername = 'cloudflare-dns.com'
  const response = await transport({
    hostname: resolver, servername, family: 4, port: 443, method: 'GET', agent: false, signal, rejectUnauthorized: true,
    path: '/dns-query?name=' + encodeURIComponent(hostname) + '&type=A',
    headers: { Host: servername, Accept: 'application/dns-json', 'Accept-Encoding': 'identity' },
  })
  const bytes = await read(response, resolver, 'dns')
  const doc: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!record(doc) || doc.Status !== 0 || doc.TC !== false || !Array.isArray(doc.Question) || doc.Question.length !== 1
    || !Array.isArray(doc.Answer) || doc.Answer.length > 32) throw invalid
  function matches(value: unknown): value is Record<string, unknown> {
    return record(value) && value.type === 1 && (value.name === hostname || value.name === hostname + '.')
  }
  if (!matches(doc.Question[0])) throw invalid
  return doc.Answer.map((item: unknown) => {
    if (!matches(item) || typeof item.data !== 'string') throw invalid
    return item.data
  })
}

// 仅重连尚未返回任何响应头的只读请求，复用同一固定地址和总超时。
// 证书、解析结果、响应体或图片校验失败均不重试。这里不能接收服务商鉴权或生图请求。
function connectArchive(transport:Transport,signal:AbortSignal):Transport {
  return async options=>{
    for (let attempt=0; ; attempt++) {
      signal.throwIfAborted()
      try {
        return await transport(options)
      } catch (error) {
        if (options.method!=='GET' || attempt>=3 || !record(error) || error.code!=='ECONNRESET') throw error
      }
    }
  }
}

/** 仅用于已核过原单的单次归档。固定 TLS 主机与解析地址，无凭据，不跟随跳转，不发起生成。 */
export async function downloadImage(source: string, addresses = resolve, transport: Transport = connect) {
  const controller = new AbortController()
  const attempt = connectArchive(transport,controller.signal)
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(() => {
    controller.abort()
    timeout.reject(invalid)
  }, 25_000)
  try {
    if (typeof source !== 'string' || source.length > 4096 || /[\s\\]/u.test(source)) throw invalid
    const url = new URL(source)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !publicName.test(url.hostname) || localName.test(url.hostname) || url.pathname.startsWith('//')) throw invalid
    let ips = await Promise.race([addresses(url.hostname), timeout.promise])
    if (ips.length && ips.every(ip => isIPv4(ip) && /^198\.(18|19)\./u.test(ip))) {
      ips = await Promise.race([publicAnswers(url.hostname, attempt, controller.signal), timeout.promise])
    }
    if (!ips.length || ips.some(ip => !isIPv4(ip) || blocked.check(ip))) throw invalid
    // 直接使用已核验的 IP，仍用原主机名校验证书。避免第二次 DNS 解析替换连接地址。
    const response = await Promise.race([attempt({
      hostname: ips[0], family: 4, port: 443, method: 'GET', path: url.pathname + url.search, agent: false,
      rejectUnauthorized: true, servername: url.hostname, signal: controller.signal,
      headers: { Host: url.hostname, Accept: 'image/png', 'Accept-Encoding': 'identity' },
    }), timeout.promise])
    const image = stripMetadata(await Promise.race([read(response, ips[0], 'png'), timeout.promise]))
    const { info } = await sharp(image.bytes, { failOn: 'warning', limitInputPixels: pngLimits.pixels })
      .timeout({ seconds: 5 }).raw().toBuffer({ resolveWithObject: true })
    if (info.width !== image.width || info.height !== image.height) throw invalid
    return { ...image, sha256: createHash('sha256').update(image.bytes).digest('hex') }
  } catch {
    // TLS、URL、下载或解码异常不可把原链接或第三方内容泄露到日志。
    throw invalid
  } finally {
    clearTimeout(timer)
  }
}
