import { createHash, randomUUID } from 'node:crypto'
import { constants, type FileHandle, link, lstat, open, realpath, unlink } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { PoolClient } from 'pg'
import sharp from 'sharp'
import {
  type Asset, type AssetPage, type AssetRequest, type FileUse,
  isAsset, parseAssetRequest, pngLimits, validDimensions,
} from '../../packages/contracts/assets.ts'
import { AuditAction, AuditOutcome, Reason } from '../../packages/contracts/enums.ts'

/** 入口已校验会话、来源和 CSRF。transaction 在绑定员工的事务提交后才返回。 */
export interface AssetContext {
  employeeId: string
  requestId: string
  transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T>
}

class AssetError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}

const missing = new AssetError(Reason.NotFound, '找不到该内容')
const invalid = new AssetError(Reason.InvalidField, '请检查素材编号、访问路径或分页参数。')
const badImage = new AssetError(Reason.InvalidAsset, '请上传不超过 2 MiB、单边不超过 8192、总像素不超过 16777216 的完整单帧 PNG。')
const conflict = new AssetError(Reason.Conflict, '该素材编号已使用，请查看原素材或使用其他编号。')
const unavailable = new AssetError(Reason.Unavailable, '素材服务暂不可用，请先核对已有记录。')

function digest(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

// 先检查真实文件签名、分块边界和校验值，避免只解析出尺寸就接受截断、拼接或动画文件。
function checkPng(data: Buffer) {
  if (data.length < 45 || !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    || data.readUInt32BE(8) !== 13 || data.toString('latin1', 12, 16) !== 'IHDR') throw badImage
  const width = data.readUInt32BE(16)
  const height = data.readUInt32BE(20)
  if (!validDimensions(width, height)) throw badImage
  for (let start = 8; start + 12 <= data.length;) {
    const size = data.readUInt32BE(start)
    const end = start + 12 + size
    const chunk = data.toString('latin1', start + 4, start + 8)
    if (end > data.length || ['acTL', 'fcTL', 'fdAT'].includes(chunk)
      || crc32(data.subarray(start + 4, end - 4)) !== data.readUInt32BE(end - 4)) throw badImage
    if (chunk === 'IEND') {
      if (size !== 0 || end !== data.length) throw badImage
      return { width, height }
    }
    start = end
  }
  throw badImage
}

async function receive(req: IncomingMessage, assetId: string) {
  const length = req.headers['content-length']
  if (req.headers['content-type']?.toLowerCase() !== 'image/png' || req.headers['content-encoding']
    || (length !== undefined && (!/^[0-9]+$/u.test(length) || Number(length) > pngLimits.bytes))) throw badImage
  let byteSize = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk) || chunk.length > pngLimits.bytes - byteSize) throw badImage
    byteSize += chunk.length
    chunks.push(chunk)
  }
  if (length !== undefined && Number(length) !== byteSize) throw badImage
  const data = Buffer.concat(chunks, byteSize)
  const { width, height } = checkPng(data)
  try {
    const { info } = await sharp(data, { failOn: 'warning', limitInputPixels: pngLimits.pixels })
      .timeout({ seconds: 5 }).raw().toBuffer({ resolveWithObject: true })
    if (info.width !== width || info.height !== height) throw badImage
  } catch {
    throw badImage
  }
  const asset: Asset = { assetId, publicId: randomUUID(), byteSize, width, height, sha256: digest(data) }
  return { data, asset }
}

async function privatePath(root: string, asset: Asset) {
  const directory = await lstat(root)
  if (!isAsset(asset) || !directory.isDirectory() || (directory.mode & 0o022) !== 0
    || await realpath(root) !== root) throw unavailable
  return join(root, asset.publicId + '.png')
}

async function writePrivate(file: FileHandle, bytes: Buffer) {
  try {
    await file.writeFile(bytes)
    await file.sync()
  } finally {
    await file.close()
  }
}

/** 同卷硬链接只发布完整文件，目标已存在时绝不覆盖。提交结果不明时保留文件供按索引核对。 */
export async function publish(root: string, asset: Asset, bytes: Buffer, auditSuccess: () => Promise<void>) {
  const destination = await privatePath(root, asset)
  const temporary = join(root, randomUUID() + '.part')
  const file = await open(temporary, 'wx', 0o600)
  let published = false
  try {
    try {
      await writePrivate(file, bytes)
      await link(temporary, destination)
      published = true
    } finally {
      await unlink(temporary)
    }
    const directory = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try { await directory.sync() } finally { await directory.close() }
    await auditSuccess()
  } catch (error) {
    if (published) await unlink(destination)
    throw error
  }
}

export async function image(root: string, asset: Asset, use: FileUse) {
  const path = await privatePath(root, asset)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const data = Buffer.alloc(asset.byteSize)
  try {
    const stats = await file.stat()
    if (!stats.isFile() || stats.nlink !== 1 || stats.size !== asset.byteSize || (stats.mode & 0o077) !== 0) throw unavailable
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw unavailable
      offset += bytesRead
    }
  } finally {
    await file.close()
  }
  if (digest(data) !== asset.sha256) throw unavailable
  if (use === 'download') return data
  const side = use === 'thumbnail' ? 256 : 1536
  return sharp(data, { failOn: 'warning', limitInputPixels: pngLimits.pixels })
    .timeout({ seconds: 5 }).resize(side, side, { fit: 'inside', withoutEnlargement: true }).png().toBuffer()
}

const assetFields = `json_build_object('assetId', asset_id::text, 'publicId', public_id::text,
  'width', width, 'height', height, 'byteSize', byte_size, 'sha256', sha256)`

export async function find(client: PoolClient, employeeId: string, column: 'asset_id' | 'public_id', id: string) {
  const { rows } = await client.query<{ asset: unknown }>(
    `SELECT ${assetFields} AS asset FROM app.asset WHERE employee_id = $1 AND ${column} = $2`, [employeeId, id],
  )
  if (!rows.length) throw missing
  const asset = rows[0].asset
  if (!isAsset(asset) || (column === 'asset_id' ? asset.assetId : asset.publicId) !== id) throw unavailable
  return asset
}

async function list(client: PoolClient, employeeId: string, pageNum: number, pageSize: number): Promise<AssetPage> {
  // 同一条查询获取总数和列表，页码越过末页时仍返回本人实际总数。
  const { rows } = await client.query<{ total: unknown, list: unknown }>(`
    SELECT (SELECT count(*)::text FROM app.asset WHERE employee_id = $1) AS total,
           COALESCE(json_agg(${assetFields} ORDER BY created_at DESC, asset_id DESC), '[]'::json) AS list
    FROM (SELECT asset_id, public_id, width, height, byte_size, sha256, created_at FROM app.asset
          WHERE employee_id = $1 ORDER BY created_at DESC, asset_id DESC LIMIT $2 OFFSET $3) AS page`,
  [employeeId, pageSize, (pageNum - 1) * pageSize])
  const row = rows[0]
  if (typeof row?.total !== 'string' || !/^\d+$/u.test(row.total) || !Number.isSafeInteger(Number(row.total))
    || !Array.isArray(row.list) || !row.list.every(isAsset) || row.list.length > pageSize) throw unavailable
  return { list: row.list, total: Number(row.total), pageNum, pageSize }
}

async function audit(client: PoolClient, requestId: string, objectId: string | null, error?: AssetError) {
  const outcome = !error ? AuditOutcome.Success : error.code === Reason.Unavailable ? AuditOutcome.Error : AuditOutcome.Denied
  await client.query('SELECT app.audit($1,$2,$3,$4,$5)',
    [requestId, AuditAction.AssetAccess, outcome, objectId, error?.code ?? null])
}

/** 仅处理业务内部异常。会话或提交异常由入口事务包装器抛出，不能当作普通文件错误。 */
async function checked<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof AssetError) throw error
    throw unavailable
  }
}

async function execute(root: string, req: IncomingMessage, context: AssetContext, route: AssetRequest, objectId: string | null) {
  const { employeeId, requestId } = context
  const success = (client: PoolClient) => audit(client, requestId, objectId)
  if (route.kind === 'file') {
    const asset = await context.transaction(client => checked(() => find(client, employeeId, 'public_id', route.publicId)))
    // 解码不占用数据库连接。文件索引不可变，交付前重新检查员工授权和索引。
    const bytes = await checked(() => image(root, asset, route.use))
    await context.transaction(client => checked(async () => {
      const current = await find(client, employeeId, 'public_id', route.publicId)
      if (current.assetId !== asset.assetId || current.sha256 !== asset.sha256) throw unavailable
      await success(client)
    }))
    return { bytes, asset, use: route.use }
  }
  if (route.kind === 'upload') {
    const { asset, data } = await checked(() => receive(req, route.assetId))
    await context.transaction(client => checked(async () => {
      const { rowCount } = await client.query(`
        INSERT INTO app.asset (employee_id, asset_id, public_id, width, height, byte_size, sha256)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (employee_id, asset_id) DO NOTHING`,
      [employeeId, asset.assetId, asset.publicId, asset.width, asset.height, asset.byteSize, asset.sha256])
      if (rowCount === 0) throw conflict
      if (rowCount !== 1) throw unavailable
      await publish(root, asset, data, () => success(client))
    }))
    return { data: asset, message: '上传成功' }
  }
  return context.transaction(client => checked(async () => {
    const data = route.kind === 'list'
      ? await list(client, employeeId, route.pageNum, route.pageSize)
      : await find(client, employeeId, 'asset_id', route.assetId)
    await success(client)
    return { data, message: '查询成功' }
  }))
}

/** 目录仅由服务部署指定。上传按本人编号去重，不覆盖原图，不自动重试。 */
export function createAssetHandler(root: string) {
  return async function handleAssets(req: IncomingMessage, res: ServerResponse, url: URL, context: AssetContext): Promise<void> {
    const route = parseAssetRequest(req.method, url)
    const objectId = !route || route.kind === 'list' ? null : route.kind === 'file' ? route.publicId : route.assetId
    try {
      if (!route) throw url.pathname.startsWith('/api/v1/files/') ? missing : invalid
      const result = await execute(root, req, context, route, objectId)
      if ('bytes' in result) {
        const disposition = result.use === 'download' ? 'attachment' : 'inline'
        res.writeHead(200, {
          'Content-Type': 'image/png', 'Content-Length': result.bytes.length,
          'Content-Disposition': disposition + '; filename="asset-' + result.asset.assetId + '.png"',
        }).end(result.bytes)
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          .end(JSON.stringify({ code: 200, data: result.data, message: result.message }))
      }
    } catch (error) {
      if (!(error instanceof AssetError)) throw error
      if (!req.readableEnded) {
        req.resume()
        res.setHeader('Connection', 'close')
      }
      await context.transaction(client => audit(client, context.requestId, objectId, error))
      res.writeHead(Math.floor(error.code / 100), { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ code: error.code, data: null, message: error.message }))
    }
  }
}

export const handleAssets = createAssetHandler('/opt/private-assets')
