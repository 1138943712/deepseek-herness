import type { workOffice } from './workfile-office.ts'

/** 只读取页面内容流的文字，不渲染 PDF、加载附件、链接、操作或脚本。 */
export function workPdf(office: ReturnType<typeof workOffice>) {
  const unsupported = '无法完整读取 PDF 文字层。请使用无加密的文字版 PDF，或转成 DOCX 后导入。'
  const tooLarge = 'PDF 内容过大，请拆分后导入。'
  const binary = (bytes: Uint8Array) => {
    const pieces: string[] = []
    for (let i = 0; i < bytes.length; i += 16384) pieces.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
    return pieces.join('')
  }
  const octets = (text: string) => Uint8Array.from(text, c => c.charCodeAt(0))
  const unhex = (h: string) => {
    const raw = h.replace(/\s/gu, '')
    if (!/^[\da-f]*$/iu.test(raw)) throw Error(unsupported)
    const bytes = new Uint8Array(Math.ceil(raw.length / 2))
    for (let i = 0; i < raw.length; i += 2) bytes[i / 2] = parseInt(raw.slice(i, i + 2).padEnd(2, '0'), 16)
    return binary(bytes)
  }
  function ascii85(stream: string) {
    const result: number[] = []
    let group = 0
    let n = 0
    for (const digit of stream.replace(/\s/gu, '').replace(/~>$/u, '')) {
      if (digit === 'z' && !n) { result.push(0, 0, 0, 0); continue }
      const value = digit.charCodeAt(0) - 33
      if (value < 0 || value > 84) throw Error(unsupported)
      group = group * 85 + value
      if (++n === 5) {
        result.push(group >>> 24, group >>> 16, group >>> 8, group)
        n = group = 0
      }
    }
    for (let i = n; i < 5; i++) group = group * 85 + 84
    for (let i = 0; i < n - 1; i++) result.push(group >>> (24 - i * 8))
    return new Uint8Array(result)
  }

  const utf16 = new TextDecoder('utf-16be', { fatal: true })
  function cmap(source: string) {
    const chars = new Map<string, string>()
    let total = 0
    function add(from: string, to: string) {
      total += to.length
      if (total > 2_000_000 || chars.size > 65536 || from.length > 4 || to.length > 32) throw Error(tooLarge)
      chars.set(unhex(from), utf16.decode(octets(unhex(to))))
    }
    for (const block of source.matchAll(/beginbf(char|range)([\s\S]*?)endbf\1/gu)) {
      const tokens = Array.from(block[2].matchAll(/<([\da-f]+)>|([\[\]])/giu), m => m[1] ?? m[2])
      for (let i = 0; i < tokens.length;) {
        const first = tokens[i++]
        const last = block[1] === 'char' ? first : tokens[i++]
        const start = parseInt(first, 16)
        const count = parseInt(last, 16) - start + 1
        const target = tokens[i++]
        if (!target || !Number.isInteger(count) || count <= 0 || count > 65536 || count > 1 && target.length > 8) throw Error(unsupported)
        for (let n = 0; n < count; n++) {
          const value = target === '[' ? tokens[i++] : n === 0 ? target : (parseInt(target, 16) + n).toString(16).padStart(target.length, '0')
          if (!value) throw Error(unsupported)
          add((start + n).toString(16).padStart(first.length, '0'), value)
        }
        if (target === '[' && tokens[i++] !== ']') throw Error(unsupported)
      }
    }
    return (raw: string) => {
      let result = ''
      for (let i = 0; i < raw.length;) {
        const pair = chars.get(raw.slice(i, i + 2))
        const value = pair ?? chars.get(raw[i])
        if (!value) throw Error(unsupported)
        result += value
        i += pair ? 2 : 1
      }
      return result
    }
  }

  /** 处理 PDF 字面量的转义、嵌套括号、八进制码和换行。 */
  function literal(source: string, start: number) {
    const escape = new Map([['n', '\n'], ['r', '\r'], ['t', '\t'], ['b', '\b'], ['f', '\f']])
    let depth = 1
    let result = ''
    for (let i = start; i < source.length; i++) {
      let c = source[i]
      if (c === '(') depth++
      if (c === ')' && !--depth) return { result, end: i + 1 }
      if (c === '\\') {
        c = source[++i]
        if (c === '\r' || c === '\n') {
          if (c === '\r' && source[i + 1] === '\n') i++
          continue
        }
        const octal = source.slice(i, i + 3).match(/^[0-7]{1,3}/u)?.[0]
        if (octal) {
          c = String.fromCharCode(parseInt(octal, 8) & 255)
          i += octal.length - 1
        } else c = escape.get(c) ?? c
      }
      result += c
    }
    throw Error(unsupported)
  }

  type Decoder = (text: string) => string
  function textLines(source: string, fonts: Map<string, Decoder>) {
    const tokens = /%[^\n\r]*|\/[\w.+-]+|[a-zA-Z*]+|<<|[<('"]/gu
    const lines: string[] = []
    let reading = false
    let font = ''
    let active: Decoder | undefined
    let pending = ''
    let line = ''
    let size = 0
    function flush() {
      if (line.trim()) lines.push(line.trim())
      line = ''
      if (lines.length > 20000) throw Error(tooLarge)
    }
    for (;;) {
      const next = tokens.exec(source)
      if (!next) break
      const token = next[0]
      if (token === 'BI') throw Error(unsupported)
      if (token === 'BT') reading = true
      if (token === 'ET') { flush(); reading = false }
      if (token.startsWith('/')) font = token.slice(1)
      if (token === 'Tf') active = fonts.get(font)
      if (token === '(' || token === '<') {
        let raw: string
        if (token === '(') {
          const parsed = literal(source, tokens.lastIndex)
          tokens.lastIndex = parsed.end
          raw = parsed.result
        } else {
          const end = source.indexOf('>', tokens.lastIndex)
          if (end === -1) throw Error(unsupported)
          raw = unhex(source.slice(tokens.lastIndex, end))
          tokens.lastIndex = end + 1
        }
        if (reading && raw) {
          if (!active) throw Error(unsupported)
          const value = active(raw)
          size += value.length
          if (size > 2_000_000) throw Error(tooLarge)
          pending += value
        }
      }
      if (!reading) continue
      if (['T*', 'Td', 'TD', 'Tm', "'", '"'].includes(token)) flush()
      if (['Tj', 'TJ', "'", '"'].includes(token)) { line += pending; pending = '' }
    }
    flush()
    return lines
  }

  async function read(bytes: Uint8Array) {
    if (bytes.length > 5 * 1024 * 1024) throw Error(tooLarge)
    const file = binary(bytes)
    if (!file.startsWith('%PDF-') || !file.includes('%%EOF') || /\/Encrypt\b|\/ObjStm\b/u.test(file)) throw Error(unsupported)
    const objects = new Map<string, { dict: string, body?: string }>()
    const re = /(\d{1,10})\s+(\d{1,5})\s+obj\b/gu
    for (;;) {
      const header = re.exec(file)
      if (!header) break
      if (objects.size > 5000) throw Error(tooLarge)
      const offset = re.lastIndex
      const end = file.indexOf('endobj', offset)
      if (end < 0) throw Error(unsupported)
      const value = file.slice(offset, end)
      const marker = /\bstream(?:\r\n?|\n)/u.exec(value)
      const dict = value.slice(0, marker?.index)
      if (dict.length > 256 * 1024) throw Error(tooLarge)
      const body = marker && value.slice(marker.index + marker[0].length, value.lastIndexOf('endstream'))
      objects.set(header[1], { dict, body: body ?? undefined })
      re.lastIndex = end + 6
    }
    function object(id?: string) {
      const info = id && objects.get(id)
      if (!info) throw Error(unsupported)
      return info
    }
    let remaining = 16 * 1024 * 1024
    const streams = new Map<string, string>()
    async function stream(id: string) {
      const cached = streams.get(id)
      if (cached !== undefined) return cached
      const { dict, body } = object(id)
      if (body === undefined) throw Error(unsupported)
      const length = Number(dict.match(/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/u)?.[1])
      let chunk = octets(length > 0 ? body.slice(0, length) : body.replace(/\r?\n$/u, ''))
      const filters = dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/u)?.[1]
      for (const filter of filters?.match(/\/\w+/gu) ?? []) {
        if (filter === '/ASCII85Decode') chunk = ascii85(binary(chunk))
        else if (filter === '/FlateDecode') chunk = await office.inflate(chunk, 'deflate', remaining)
        else throw Error(unsupported)
      }
      remaining -= chunk.length
      if (remaining < 0) throw Error(tooLarge)
      const result = binary(chunk)
      streams.set(id, result)
      return result
    }
    const decoders = new Map<string, Decoder>()
    async function decoder(id: string) {
      const cached = decoders.get(id)
      if (cached) return cached
      const font = object(id).dict
      const map = font.match(/\/ToUnicode\s+(\d+)\s+\d+\s+R/u)?.[1]
      let decode: Decoder
      if (/\/UniGB-(?:UTF16|UCS2)-H\b/u.test(font)) decode = text => utf16.decode(octets(text))
      else if (map) decode = cmap(await stream(map))
      else if (!/\/(?:Type0|Identity-[HV])\b/u.test(font)) {
        const western = new TextDecoder('windows-1252')
        decode = text => western.decode(octets(text))
      } else decode = () => { throw Error(unsupported) }
      decoders.set(id, decode)
      return decode
    }
    const pages: string[] = []
    const seen = new Set<string>()
    function visit(id: string) {
      if (seen.has(id) || seen.size > 500) throw Error(unsupported)
      seen.add(id)
      const dict = object(id).dict
      if (/\/Type\s*\/Page\b/u.test(dict)) pages.push(dict)
      else for (const child of (dict.match(/\/Kids\s*\[([^\]]*)\]/u)?.[1] ?? '').matchAll(/(\d+)\s+\d+\s+R/gu)) visit(child[1])
    }
    const catalog = Array.from(objects.values()).find(obj => /\/Type\s*\/Catalog\b/u.test(obj.dict))
    const root = catalog?.dict.match(/\/Pages\s+(\d+)\s+\d+\s+R/u)?.[1]
    if (!root) throw Error(unsupported)
    visit(root)
    const lines: string[] = []
    let bytesRead = 0
    for (const page of pages) {
      const resources = page.match(/\/Resources\s+(\d+)\s+\d+\s+R/u)?.[1]
      const resource = resources ? object(resources).dict : page
      const fonts = resource.match(/\/Font\s+(\d+)\s+\d+\s+R/u)?.[1]
      const names = fonts ? object(fonts).dict : resource.match(/\/Font\s*<<([\s\S]*?)>>/u)?.[1] ?? ''
      const mapping = new Map<string, Decoder>()
      for (const item of names.matchAll(/\/([\w.+-]+)\s+(\d+)\s+\d+\s+R/gu)) mapping.set(item[1], await decoder(item[2]))
      const contents = page.match(/\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/u)?.[1] ?? ''
      const parts: string[] = []
      for (const ref of contents.matchAll(/(\d+)\s+\d+\s+R/gu)) {
        const piece = await stream(ref[1])
        bytesRead += piece.length
        if (bytesRead > 16 * 1024 * 1024) throw Error(tooLarge)
        parts.push(piece)
      }
      const paragraphs = textLines(parts.join('\n'), mapping)
      if (!paragraphs.length) throw Error(unsupported)
      lines.push(...paragraphs)
      if (lines.length > 20000) throw Error(tooLarge)
    }
    if (!lines.length) throw Error(unsupported)
    return lines
  }

  /** PDF 1.4，中文字体使用预定义 CMap，正文可复制检索。所有对象仅含 ASCII，偏移按字节累计。 */
  function report(paragraphs: string[]) {
    const pages: string[] = []
    let page = ''
    let line = 0
    function emit(value: string) {
      if (line === 45) { pages.push(page); line = 0; page = '' }
      let hex = ''
      for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4, '0')
      page += `BT /F1 10 Tf 44 ${789 - line * 16} Td <${hex}> Tj ET\n`
      if (pages.length > 200) throw Error('报告超过 200 页，请缩小筛选范围或导出表格。')
      line++
    }
    for (const text of paragraphs) {
      const chars = Array.from(text.replace(/[\x00-\x1f]/gu, ' '))
      for (let i = 0; i < chars.length; i += 48) emit(chars.slice(i, i + 48).join(''))
    }
    if (page) pages.push(page)
    const font = '/BaseFont /STSong-Light'
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => 5 + i * 2 + ' 0 R').join(' ')}] >>`,
      `<< /Type /Font /Subtype /Type0 ${font} /Encoding /UniGB-UCS2-H /DescendantFonts [4 0 R] >>`,
      `<< /Type /Font /Subtype /CIDFontType0 ${font} /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>`,
    ]
    for (const content of pages) {
      objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
        `<< /Length ${content.length} >>\nstream\n${content}endstream`)
    }
    let output = '%PDF-1.4\n'
    const offsets: string[] = []
    objects.forEach((value, i) => {
      offsets.push(String(output.length).padStart(10, '0') + ' 00000 n \n')
      output += `${i + 1} 0 obj\n${value}\nendobj\n`
    })
    const size = objects.length + 1
    const start = output.length
    output += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`
    return new Blob([output], { type: 'application/pdf' })
  }
  return { read, report }
}
