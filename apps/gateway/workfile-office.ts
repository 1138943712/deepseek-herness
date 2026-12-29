import type { AnalysisEvidence } from '../../packages/contracts/workfile-agent.ts'
import type { workData, WorkTable } from '../../packages/contracts/workfile.ts'

/** 浏览器本地读取 Office Open XML 的纯数据部分。仅在内存按固定条目名解压，不访问外链。 */
export function workOffice(data: ReturnType<typeof workData>) {
  const encoder = new TextEncoder()
  const maxExpanded = 24 * 1024 * 1024
  const bad = '文件格式损坏，或含加密内容、宏或不支持的结构。请另存为普通文档。'
  const tooLarge = '解压后数据量过大，请拆分文件。'
  function crc32(bytes: Uint8Array) {
    let crc = -1
    for (const b of bytes) {
      crc ^= b
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
    }
    return ~crc >>> 0
  }

  /** 先查目录标称大小，解压时另查实际字节数，不能信任压缩头。 */
  async function inflate(input: Uint8Array, format: 'deflate' | 'deflate-raw', limit: number) {
    const stream = new Blob([new Uint8Array(input)]).stream().pipeThrough(new DecompressionStream(format))
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        total += chunk.value.length
        if (total > limit) {
          await reader.cancel()
          throw Error(tooLarge)
        }
        chunks.push(chunk.value)
      }
    } finally {
      reader.releaseLock()
    }
    const output = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length }
    return output
  }

  function archive(bytes: Uint8Array) {
    if (bytes.length > data.maxBytes) throw Error(tooLarge)
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const short = (at: number) => dv.getUint16(at, true)
    const long = (at: number) => dv.getUint32(at, true)
    let end = bytes.length - 22
    while (end >= Math.max(0, bytes.length - 65557) && long(end) !== 0x06054b50) end--
    if (end < Math.max(0, bytes.length - 65557) || short(end + 4) || short(end + 6) ||
      long(0) !== 0x04034b50 || bytes.length !== end + 22 + short(end + 20)) throw Error(bad)
    const count = short(end + 10)
    if (count > 1024) throw Error(tooLarge)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const parts = new Map<string, { compressed: Uint8Array, method: number, size: number, crc: number }>()
    let total = 0
    const directory = long(end + 16)
    let i = directory
    for (let n = 0; n < count; n++) {
      if (i + 46 > end || long(i) !== 0x02014b50 || short(i + 8) & 1) throw Error(bad)
      const method = short(i + 10)
      const offset = long(i + 42)
      const size = long(i + 24)
      const nameEnd = i + 46 + short(i + 28)
      const name = decoder.decode(bytes.subarray(i + 46, nameEnd))
      if (name.includes('..') || /^[\\/]|\\|vbaProject|activeX|\.bin$/iu.test(name) || parts.has(name) ||
        offset + 30 > directory || long(offset) !== 0x04034b50 || short(offset + 8) !== method || short(offset + 6) & 1) throw Error(bad)
      const begin = offset + 30 + short(offset + 26)
      const start = begin + short(offset + 28)
      const finish = start + long(i + 20)
      if (finish > directory || name !== decoder.decode(bytes.subarray(offset + 30, begin))) throw Error(bad)
      total += size
      if (total > maxExpanded) throw Error(tooLarge)
      parts.set(name, { compressed: bytes.subarray(start, finish), method, size, crc: long(i + 16) })
      i = nameEnd + short(i + 30) + short(i + 32)
    }
    if (i !== end) throw Error(bad)
    async function xml(name: string) {
      const part = parts.get(name)
      if (!part || ![0, 8].includes(part.method)) throw Error(bad)
      const raw = part.method === 0 ? part.compressed : await inflate(part.compressed, 'deflate-raw', part.size)
      if (raw.length !== part.size || crc32(raw) !== part.crc) throw Error(bad)
      const text = decoder.decode(raw)
      if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/iu.test(text)) throw Error(bad)
      if (text.split('<', 850001).length > 850000) throw Error(tooLarge)
      const doc = new DOMParser().parseFromString(text, 'application/xml')
      if (doc.getElementsByTagName('parsererror').length) throw Error(bad)
      return doc
    }
    return { xml, has: (name: string) => parts.has(name) }
  }

  const nodes = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS('*', tag))
  const runs = (el: Element) => nodes(el, 't').map(item => item.textContent).join('')
  function column(ref: string) {
    let index = 0
    for (const char of ref) index = index * 26 + char.charCodeAt(0) - 64
    return index - 1
  }
  function letters(index: number): string {
    const first = Math.floor(index / 26)
    return (first ? letters(first - 1) : '') + String.fromCharCode(65 + index % 26)
  }

  async function workbook(bytes: Uint8Array) {
    const zip = archive(bytes)
    const book = await zip.xml('xl/workbook.xml')
    const links = await zip.xml('xl/_rels/workbook.xml.rels')
    const shared = zip.has('xl/sharedStrings.xml') ? nodes(await zip.xml('xl/sharedStrings.xml'), 'si').map(runs) : []
    const sheets = nodes(book, 'sheet').filter(sheet => !sheet.hasAttribute('state') || sheet.getAttribute('state') === 'visible')
      .map(sheet => {
        const id = Array.from(sheet.attributes).find(a => a.localName === 'id')?.value
        const link = nodes(links, 'Relationship').find(rel => rel.getAttribute('Id') === id)
        const name = sheet.getAttribute('name')
        const path = link?.getAttribute('Target')?.replace(/^\/?xl\//u, '')
        if (!name || !path || !/^worksheets\/[\w.-]+\.xml$/u.test(path) || link?.getAttribute('TargetMode') === 'External') throw Error(bad)
        return { name, path: 'xl/' + path }
      })
    if (!sheets.length || sheets.length > 128) throw Error('文件没有可见的工作表，或工作表数量超过 128。')
    async function read(index: number): Promise<WorkTable> {
      const sheet = sheets[index]
      if (!sheet) throw Error(bad)
      const xml = await zip.xml(sheet.path)
      const lines: string[][] = []
      const source: number[] = []
      let size = 0
      for (const row of nodes(xml, 'row')) {
        const fields: string[] = []
        const number = Number(row.getAttribute('r') ?? String((source.at(-1) ?? 0) + 1))
        if (!Number.isSafeInteger(number) || number <= (source.at(-1) ?? 0)) throw Error(bad)
        for (const cell of nodes(row, 'c')) {
          const ref = cell.getAttribute('r')
          const letter = ref?.match(/^([A-Z]{1,3})\d+$/u)?.[1]
          const idx = ref === null ? fields.length : letter ? column(letter) : -1
          if (idx < fields.length || idx >= data.maxColumns) throw Error('列位置有误或超过 128 列。')
          const kind = cell.getAttribute('t')
          const value = nodes(cell, 'v')[0]?.textContent ?? ''
          const field = kind === 'inlineStr' ? runs(cell) : kind === 's' ? (/^\d+$/u.test(value) ? shared[Number(value)] : undefined) : value
          if (field === undefined) throw Error(bad)
          size += field.length
          if (size > data.maxBytes) throw Error(tooLarge)
          fields[idx] = field
        }
        source.push(number)
        lines.push(fields)
        if (lines.length > data.maxRows + 1) throw Error(tooLarge)
      }
      return data.table(lines, source)
    }
    return { names: sheets.map(sheet => sheet.name), read }
  }

  async function documentText(bytes: Uint8Array) {
    const xml = await archive(bytes).xml('word/document.xml')
    const body = nodes(xml, 'body')[0]
    if (!body) throw Error(bad)
    const paragraphs = nodes(body, 'p')
    if (paragraphs.length > data.maxRows) throw Error(tooLarge)
    return paragraphs.map(runs)
  }

  /** 写入无宏、无外链和无公式的 OOXML 副本，原件保留。 */
  function zip(parts: Record<string, string>) {
    const local: Uint8Array<ArrayBuffer>[] = []
    const central: Uint8Array<ArrayBuffer>[] = []
    let offset = 0
    for (const [path, content] of Object.entries(parts)) {
      const name = encoder.encode(path)
      const bytes = encoder.encode(content)
      const header = new DataView(new ArrayBuffer(30))
      header.setUint32(0, 0x04034b50, true)
      header.setUint16(4, 20, true)
      header.setUint16(12, 33, true)
      header.setUint32(14, crc32(bytes), true)
      header.setUint32(18, bytes.length, true)
      header.setUint32(22, bytes.length, true)
      header.setUint16(26, name.length, true)
      const entry = new DataView(new ArrayBuffer(46))
      entry.setUint32(0, 0x02014b50, true)
      entry.setUint16(4, 20, true)
      new Uint8Array(entry.buffer).set(new Uint8Array(header.buffer, 4), 6)
      entry.setUint32(42, offset, true)
      local.push(new Uint8Array(header.buffer), name, bytes)
      central.push(new Uint8Array(entry.buffer), name)
      offset += 30 + name.length + bytes.length
    }
    const end = new DataView(new ArrayBuffer(22))
    end.setUint32(0, 0x06054b50, true)
    end.setUint16(8, central.length / 2, true)
    end.setUint16(10, central.length / 2, true)
    end.setUint32(12, central.reduce((n, item) => n + item.length, 0), true)
    end.setUint32(16, offset, true)
    return [...local, ...central, new Uint8Array(end.buffer)]
  }

  const rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const type = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const mime = 'application/vnd.openxmlformats-officedocument.'
  const escape = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu, '�')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;')
  function packageParts(path: string, kind: string, extra = '') {
    return {
      '_rels/.rels': `<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${type}/officeDocument" Target="${path}"/></Relationships>`,
      '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${path}" ContentType="${mime + kind}.main+xml"/>${extra}</Types>`,
    }
  }
  function worksheet(lines: string[][]) {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    const rows = lines.map((line, r) => {
      const cells = line.map((value, c) => {
        const ref = letters(c) + (r + 1)
        // 文本货号、前导零和超长整数保留原貌。计算结果可直接求和。
        if (r > 0 && /^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value) && value.replace('.', '').length <= 15) {
          return `<c r="${ref}"><v>${value}</v></c>`
        }
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`
      })
      return `<row r="${r + 1}">${cells.join('')}</row>`
    })
    return `<worksheet xmlns="${ns}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${lines[0].length}" width="20" customWidth="1"/></cols><sheetData>${rows.join('')}</sheetData><autoFilter ref="A1:${letters(lines[0].length - 1)}${lines.length}"/></worksheet>`
  }
  function xlsx(lines:string[][],evidence?:AnalysisEvidence) {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    const sheets=[{name:'数据明细',lines}]
    if(evidence?.groups) sheets.push({name:'分组汇总',lines:evidence.groups})
    if(evidence) sheets.push({name:'核算依据',lines:evidence.rows})
    const metadata=sheets.map((sheet,i)=>({name:sheet.name,file:'worksheets/sheet'+(i+1)+'.xml',id:i+1}))
    const parts=packageParts('xl/workbook.xml','spreadsheetml.sheet',metadata.map(m=>
      `<Override PartName="/xl/${m.file}" ContentType="${mime}spreadsheetml.worksheet+xml"/>`).join(''))
    const titles=metadata.map(m=>`<sheet name="${m.name}" sheetId="${m.id}" r:id="rId${m.id}"/>`).join('')
    const links=metadata.map(m=>`<Relationship Id="rId${m.id}" Type="${type}/worksheet" Target="${m.file}"/>`).join('')
    return new Blob(zip({
      ...parts,
      'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${type}"><sheets>${titles}</sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${rels}">${links}</Relationships>`,
      ...Object.fromEntries(metadata.map((m,i)=>['xl/'+m.file,worksheet(sheets[i].lines)])),
    }),{type:mime+'spreadsheetml.sheet'})
  }
  function docx(paragraphs: string[]) {
    const content = paragraphs.map((line, i) => {
      const style = i === 0 ? '<w:rPr><w:b/><w:color w:val="184290"/><w:sz w:val="36"/></w:rPr>' : ''
      return `<w:p><w:r>${style}<w:t xml:space="preserve">${escape(line)}</w:t></w:r></w:p>`
    })
    return new Blob(zip({
      ...packageParts('word/document.xml', 'wordprocessingml.document'),
      'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${content.join('')}</w:body></w:document>`,
    }), { type: mime + 'wordprocessingml.document' })
  }
  return { workbook, documentText, xlsx, docx, inflate }
}
