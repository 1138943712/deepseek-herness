/** 本地 PNG 的字节、解码像素及单边上限。原图不可覆盖，预览不改变原图摘要。 */
export const pngLimits = { bytes: 2 * 1024 * 1024, pixels: 16_777_216, side: 8192 } as const
/** 云端成品可能超过手动上传限制。入口的手动上传仍严格限于 2 MiB。 */
export const archiveBytes = 8 * 1024 * 1024

export interface Asset {
  assetId: string
  publicId: string
  width: number
  height: number
  byteSize: number
  sha256: string
}

export interface AssetPage {
  list: Asset[]
  pageNum: number
  pageSize: number
  total: number
}

export type FileUse = 'thumbnail' | 'preview' | 'download'
export type AssetRequest =
  | { kind: 'list', pageNum: number, pageSize: number }
  | { kind: 'upload' | 'detail', assetId: string }
  | { kind: 'file', publicId: string, use: FileUse }

const localId = /^[1-9][0-9]{0,11}$/u
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

export function validDimensions(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
    && width <= pngLimits.side && height <= pngLimits.side && width * height <= pngLimits.pixels
}

/** 数据库返回值也经过同一契约，拒绝额外字段，禁止把路径、员工号带回浏览器。 */
export function isAsset(value: unknown): value is Asset {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 6
    && 'assetId' in value && typeof value.assetId === 'string' && localId.test(value.assetId)
    && 'publicId' in value && typeof value.publicId === 'string' && uuid.test(value.publicId)
    && 'width' in value && typeof value.width === 'number' && 'height' in value && typeof value.height === 'number'
    && validDimensions(value.width, value.height)
    && 'byteSize' in value && typeof value.byteSize === 'number' && Number.isInteger(value.byteSize)
    && value.byteSize > 0 && value.byteSize <= archiveBytes
    && 'sha256' in value && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256)
}

/** 仅接受明确字段。分页偏移必须能精确表示，重复字段、跨员工筛选和混用游标一律拒绝。 */
export function parseAssetRequest(method: string | undefined, url: URL): AssetRequest | undefined {
  const { pathname, searchParams } = url
  if (method === 'GET' && pathname === '/api/v1/assets') {
    for (const name of searchParams.keys()) {
      if ((name !== 'pageNum' && name !== 'pageSize') || searchParams.getAll(name).length !== 1) return
    }
    const number = searchParams.get('pageNum') ?? '1'
    const size = searchParams.get('pageSize') ?? '20'
    if (!/^[1-9][0-9]*$/u.test(number) || !/^[1-9][0-9]{0,2}$/u.test(size)) return
    const pageNum = Number(number)
    const pageSize = Number(size)
    if (!Number.isSafeInteger(pageNum) || !Number.isSafeInteger(pageNum * pageSize) || pageSize > 100) return
    return { kind: 'list', pageNum, pageSize }
  }
  if (searchParams.size) return
  const assetId = /^\/api\/v1\/assets\/([^/]+)$/u.exec(pathname)?.[1]
  if (assetId && localId.test(assetId) && (method === 'GET' || method === 'POST')) {
    return { kind: method === 'GET' ? 'detail' : 'upload', assetId }
  }
  const file = /^\/api\/v1\/files\/([^/]+)\/([^/]+)$/u.exec(pathname)
  if (!file || method !== 'GET' || !uuid.test(file[1])) return
  const use = file[2]
  if (use === 'thumbnail' || use === 'preview' || use === 'download') return { kind: 'file', publicId: file[1], use }
}
