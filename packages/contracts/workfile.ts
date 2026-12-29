/** 数据仅存在于员工当前页面，结构化摘要不携带原始行、表头、文件名或搜索词。 */
export interface WorkTable {
  columns: string[]
  rows: string[][]
  sourceRows: number[]
}

export interface WorkQuery {
  previous?: number
  current?: number
  stock?: number
  unitCost?: number
  drop?: string
  minStock?: string
  minCost?: string
  keyword?: string
}

/** 纯函数工厂也在浏览器独立运行。不依赖外部变量或员工状态。 */
export function workData() {
  const maxBytes = 5 * 1024 * 1024
  const maxCells = 200_000
  const maxRows = 20_000
  const maxColumns = 128
  const tooLarge = '数据过大，请拆分为每份不超过 2 万行、128 列、20 万格的文件。'
  function table(lines: string[][], numbers?: number[]): WorkTable {
    const width = lines.reduce((size, row) => Math.max(size, row.length), 0)
    if (lines.length > maxRows + 1 || width > maxColumns || width * lines.length > maxCells) throw Error(tooLarge)
    const sourceRows: number[] = []
    const rows: string[][] = []
    let length = 0
    for (const [index, line] of lines.entries()) {
      const row = Array.from({ length: width }, (_, i) => line[i] ?? '')
      for (const text of row) {
        length += text.length
        if (length > maxBytes || text.length > 32_767) throw Error('内容过长，请拆分文件或缩短单个单元格。')
      }
      if (!row.some(cell => cell.trim())) continue
      rows.push(row)
      sourceRows.push(numbers?.[index] ?? index + 1)
    }
    const columns = rows.shift()
    sourceRows.shift()
    if (!columns || !rows.length) throw Error('没有可分析的记录。请确认包含表头和数据行。')
    return { columns, rows, sourceRows }
  }

  function csv(bytes: Uint8Array) {
    if (bytes.length > maxBytes) throw Error(tooLarge)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      try {
        text = new TextDecoder('gb18030', { fatal: true }).decode(bytes)
      } catch {
        throw Error('CSV 编码不支持，请另存为 UTF-8。')
      }
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text)) throw Error('文件含二进制内容，请检查 CSV 格式。')
    const header = text.split(/[\r\n]/u, 1)[0].replace(/"[^"]*"/gu, '')
    const sep = [',', '\t', ';'].sort((a, b) => header.split(b).length - header.split(a).length)[0]
    const lines: string[][] = []
    let line: string[] = []
    let value = ''
    let quoted = false
    let closed = false
    let cells = 0
    for (let i = 0; i <= text.length; i++) {
      const c = text[i] ?? '\n'
      if (quoted) {
        if (c !== '"') value += c
        else if (text[i + 1] === '"') { value += '"'; i++ }
        else { quoted = false; closed = true }
      } else if (c === sep || c === '\r' || c === '\n') {
        line.push(value)
        value = ''
        closed = false
        if (++cells > maxCells || line.length > maxColumns) throw Error(tooLarge)
        if (c !== sep) {
          if (c === '\r' && text[i + 1] === '\n') i++
          if (i < text.length || line.length > 1 || line[0]) lines.push(line)
          line = []
          if (lines.length > maxRows + 1) throw Error(tooLarge)
        }
      } else if (closed || c === '"' && value) {
        throw Error('CSV 的引号或分隔符有误，请检查源文件。')
      } else if (c === '"') quoted = true
      else value += c
    }
    if (quoted) throw Error('CSV 引号未闭合，请检查源文件。')
    return table(lines)
  }

  function csvText(lines: string[][]) {
    // 即使整格用引号包裹，电子表格程序仍可能执行公式。
    const safe = (cell: string) => {
      const prefix = /^[\s\u200b]*[=+\-@＝＋－＠]/u.test(cell) || /^[\t\r\n]/u.test(cell)
      return '"' + (prefix ? "'" : '') + cell.replaceAll('"', '""') + '"'
    }
    return '\ufeff' + lines.map(line => line.map(safe).join(',')).join('\r\n')
  }

  function detect(columns: string[]): WorkQuery {
    const names = columns.map(name => name.toLowerCase().replace(/[\s_()（）元/件-]/gu, ''))
    function find(pattern: RegExp) {
      const index = names.findIndex(name => pattern.test(name))
      return index < 0 || names.some((name, i) => i !== index && pattern.test(name)) ? undefined : index
    }
    return {
      previous: find(/^(?:(?:上期|上周|上月|前期|去年同期|上一周期|前7天|前30天)销量|销量(?:上期|上周|上月)|previous(?:sales)?|prevsales)$/u),
      current: find(/^(?:(?:本期|本周|本月|当期|当月|当前|近7天|近30天|最近7天|最近30天)?销量|销量(?:本期|本周|本月)|current(?:sales)?)$/u),
      stock: find(/^(?:(?:可用|实际|当前|现有)?库存(?:量|数)?|stock|inventory)$/u),
      unitCost: find(/^(?:成本|成本价|单位成本|单成本|成本单价|采购价|unitcost|cost)$/u),
    }
  }

  /** 销量与库存按非负整数处理，单位成本以万分之一元计，比较不使用浮点近似。 */
  function decimal(value: string, digits = 0) {
    const [whole, fraction = '', extra] = value.trim().split('.')
    if (extra !== undefined || fraction.length > digits || !/^\d*$/u.test(fraction) ||
      !/^(?:\d{1,15}|\d{1,3}(?:,\d{3}){1,4})$/u.test(whole)) return
    return BigInt(whole.replaceAll(',', '') + fraction.padEnd(digits, '0'))
  }
  function format(v: bigint, digits: number) {
    const s = v.toString().padStart(digits + 1, '0')
    return s.slice(0, -digits) + '.' + s.slice(-digits)
  }
  function analyze(input: WorkTable, query: WorkQuery) {
    const { previous, current, stock, unitCost } = query
    const selected = [previous, current, stock, unitCost].filter(index => index !== undefined)
    if (selected.some(index => !Number.isInteger(index) || index < 0 || index >= input.columns.length) ||
      new Set(selected).size !== selected.length) throw Error('各指标需选择不同的有效列。')
    const compare = previous !== undefined && current !== undefined
    const inventory = stock !== undefined && unitCost !== undefined
    const threshold = (value: string | undefined, digits: number, allowed: boolean, label: string) => {
      if (!value?.trim()) return
      if (!allowed) throw Error('请先选择' + label + '对应的列。')
      const n = decimal(value, digits)
      if (n === undefined) throw Error('请检查' + label + '，应为非负数，最多 ' + digits + ' 位小数。')
      return n
    }
    const drop = threshold(query.drop, 2, compare, '上期和本期销量')
    if (drop !== undefined && drop > 10000n) throw Error('降幅应在 0% 至 100% 之间。')
    const minStock = threshold(query.minStock, 0, stock !== undefined, '库存')
    const minCost = threshold(query.minCost, 4, inventory, '库存和单位成本')
    const keyword = query.keyword?.trim().toLowerCase()
    const columns = ['来源序号', ...input.columns]
    if (compare) columns.push('销量降幅')
    if (inventory) columns.push('库存金额（元）')
    const rows: string[][] = []
    let missing = 0
    let sum = 0n
    let priced = 0
    let units = 0n
    let counted = 0
    let down = 0
    let flat = 0
    let up = 0
    for (const [index, row] of input.rows.entries()) {
      if (keyword && !row.some(cell => cell.toLowerCase().includes(keyword))) continue
      const before = previous !== undefined ? decimal(row[previous]) : undefined
      const now = current !== undefined ? decimal(row[current]) : undefined
      const quantity = stock !== undefined ? decimal(row[stock]) : undefined
      const cost = unitCost !== undefined ? decimal(row[unitCost], 4) : undefined
      const amount = quantity !== undefined && cost !== undefined ? quantity * cost : undefined
      const delta = before && now !== undefined ? (before - now) * 10000n : undefined
      if (compare && delta === undefined || stock !== undefined && quantity === undefined || inventory && amount === undefined) missing++
      if (drop !== undefined && (delta === undefined || !before || delta < before * drop) ||
        minStock !== undefined && (quantity === undefined || quantity < minStock) ||
        minCost !== undefined && (amount === undefined || amount < minCost)) continue
      const line = [String(input.sourceRows[index]), ...row]
      if (compare) {
        if (!before || delta === undefined) line.push(before === 0n ? '上期为零' : '无法计算')
        else {
          if (delta < 0) up++
          else if (delta > 0) down++
          else flat++
          const abs = (delta < 0 ? -delta : delta) + before / 2n
          line.push((delta < 0 ? '-' : '') + format(abs / before, 2) + '%')
        }
      }
      if (quantity !== undefined) { counted++; units += quantity }
      if (inventory) {
        if (amount !== undefined) { priced++; sum += amount }
        line.push(amount === undefined ? '无法计算' : format(amount, 4))
      }
      rows.push(line)
    }
    const criteria: string[] = []
    if (keyword) criteria.push('已按关键词筛选')
    if (drop !== undefined) criteria.push('销量降幅 ≥ ' + format(drop, 2) + '%')
    if (minStock !== undefined) criteria.push('库存 ≥ ' + minStock + ' 件')
    if (minCost !== undefined) criteria.push('库存金额 ≥ ' + format(minCost, 4) + ' 元')
    const movement = compare ? '匹配记录中销量下降 ' + down + ' 条、持平 ' + flat + ' 条、上升 ' + up + ' 条，无法比较 ' + (rows.length - down - flat - up) + ' 条。' : ''
    const summary = [
      criteria.join('，') || '全部记录',
      '共 ' + input.rows.length + ' 条，符合条件 ' + rows.length + ' 条。',
      ...(movement ? [movement] : []),
      ...(stock !== undefined ? ['可统计库存 ' + counted + ' 条' + (counted ? '，合计 ' + units + ' 件。' : '。')] : []),
      ...(inventory ? ['可核算金额 ' + priced + ' 条' + (priced ? '，合计 ' + format(sum, 4) + ' 元。' : '。')] : []),
      ...(missing ? ['筛选前有 ' + missing + ' 条指标缺失、格式异常或上期为零，无法计算的指标不参与对应筛选或合计。'] : []),
    ]
    // 只提供用户可见的行数和降幅条件，不复制库存、成本或关键词。
    const brief = '本地数据分析' + (drop !== undefined ? '，销量降幅至少 ' + format(drop, 2) + '%' : '') +
      (keyword || minStock !== undefined || minCost !== undefined ? '，含其他筛选条件' : '') + '。' + summary[1] + movement
    return { columns, rows, summary, brief, missing }
  }
  return { maxBytes, maxCells, maxRows, maxColumns, table, csv, csvText, detect, analyze, decimal, format }
}
