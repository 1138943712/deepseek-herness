import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { workData, type WorkQuery } from '../../packages/contracts/workfile.ts'
import { workOffice } from '../../apps/gateway/workfile-office.ts'
import { workPdf } from '../../apps/gateway/workfile-pdf.ts'
import { workfileMount } from '../../apps/gateway/workfile-panel.ts'

const data = workData()
const office = workOffice(data)
const pdf = workPdf(office)
const utf = (text: string) => Buffer.from(text, 'utf8')
const parse = (text: string) => data.csv(utf(text))

test('CSV 正确处理中文 UTF-8 BOM', () => assert.deepEqual(parse('\ufeff货号,数量\r\n001,0\r\n').columns, ['货号', '数量']))
test('CSV 兼容 GB18030', () => assert.deepEqual(data.csv(Buffer.from('d6d0cec40a3132', 'hex')).columns, ['中文']))
test('CSV 列中逗号', () => assert.deepEqual(parse('货号,数量\n"A,B","1,200"').rows[0], ['A,B', '1,200']))
test('CSV 双引号与换行', () => assert.equal(parse('备注\n"a""b\nc"').rows[0][0], 'a"b\nc'))
test('CSV 分号格式', () => assert.deepEqual(parse('a;b\n1;2').rows, [['1', '2']]))
test('CSV 制表符格式', () => assert.deepEqual(parse('a\tb\r1\t2').columns, ['a', 'b']))
test('CSV 空行过滤保留来源序号', () => assert.deepEqual(parse('\nSKU\n01\n\n02').sourceRows, [3, 5]))
test('CSV 短行仅补空白', () => assert.deepEqual(parse('a,b,c\n1,2\n1,,3').rows, [['1', '2', ''], ['1', '', '3']]))
test('CSV 保留首尾空白', () => assert.equal(parse('a\n test ').rows[0][0], ' test '))
test('CSV 超长编号保持字符串', () => assert.equal(parse('a\n99000000000000001').rows[0][0], '99000000000000001'))

const badCsv = [
  ['只有表头', 'a,b'], ['没有内容', ''], ['未闭合引号', 'a\n"xx'], ['引号后有字', 'a\n"x"Q'],
  ['中间引号', 'a\n1"b'], ['二进制', 'a\n1\0b'], ['超长单元格', 'a\n' + 'x'.repeat(32768)],
  ['列数超限', 'x,'.repeat(data.maxColumns) + 'a\n1'], ['行数超限', 'a\n'.repeat(data.maxRows + 2)],
  ['单元格超限', 'a,a,a,a,a,a,a,a,a,a,a\n'.repeat(19000)],
]
for (const [title, text] of badCsv) test('CSV 拒绝' + title, () => assert.throws(() => parse(text)))
test('CSV 拒绝超限字节', () => assert.throws(() => data.csv(new Uint8Array(data.maxBytes + 1))))
test('CSV 拒绝损坏编码', () => assert.throws(() => data.csv(new Uint8Array([255, 255]))))
test('CSV 往返保留双引号、换行和列分隔', () => {
  const rows = [['列名', '数量'], ['行一,\n"行二"', '01']]
  assert.deepEqual(parse(data.csvText(rows)).rows, rows.slice(1))
})
for (const marker of ['=1+2', '\t-1+2', '@sum', ' +cmd', '＝1', '－200', '\u200b＠cmd']) {
  test('CSV 公式防护 ' + JSON.stringify(marker), () => {
    const result = parse(data.csvText([['列'], [marker]]))
    assert.equal(result.rows[0][0], "'" + marker)
  })
}

const sample = parse('商品编号,上期销量,本期销量,库存,单位成本（元）\nA,100,80,2,0.1000\nB,100,120,20,2.3456\nC,0,0,0,0\nD,1,0,,3\nE,,,4,\nF,3,2,5,8.5')
const defaults = data.detect(sample.columns)
const calc = (conditions: WorkQuery = {}) => data.analyze(sample, { ...defaults, ...conditions })
const skus = (conditions: WorkQuery) => calc(conditions).rows.map(row => row[1])
test('识别中文销量和成本列', () => assert.deepEqual(defaults, { previous: 1, current: 2, stock: 3, unitCost: 4 }))
test('识别英文指标列', () => assert.deepEqual(data.detect(['SKU', 'previous_sales', 'current_sales', 'stock', 'unit_cost']), defaults))
test('同名列有歧义不做默认选择', () => assert.equal(data.detect(['库存', '库存']).stock, undefined))
test('保持原始行顺序', () => assert.deepEqual(skus({}), ['A', 'B', 'C', 'D', 'E', 'F']))
test('来源序号取自原表', () => assert.equal(calc({ keyword: 'F' }).rows[0][0], '7'))
test('大小写不敏感查找', () => assert.deepEqual(skus({ keyword: ' b ' }), ['B']))
test('降幅临界值包含等于', () => assert.deepEqual(skus({ drop: '20' }), ['A', 'D', 'F']))
test('提升降幅不保留旧结果', () => assert.deepEqual(skus({ drop: '20.01' }), ['D', 'F']))
test('零降幅不含增长或缺失', () => assert.deepEqual(skus({ drop: '0' }), ['A', 'D', 'F']))
test('完全无销量', () => assert.deepEqual(skus({ drop: '100' }), ['D']))
test('筛选采用未舍入的分数', () => assert.deepEqual(skus({ drop: '33.34' }), ['D']))
test('上期为零时不生成虚假的百分比', () => assert.equal(calc().rows[2].at(-2), '上期为零'))
test('增长显示负降幅', () => assert.equal(calc().rows[1].at(-2), '-20.00%'))
test('百分比显示舍入', () => assert.equal(calc().rows[5].at(-2), '33.33%'))
test('未知销量保持未知', () => assert.equal(calc().rows[4].at(-2), '无法计算'))
test('库存为零和未知库存区分', () => assert.deepEqual(skus({ minStock: '0' }), ['A', 'B', 'C', 'E', 'F']))
test('缺失成本不作为零成本', () => assert.deepEqual(skus({ minCost: '0' }), ['A', 'B', 'C', 'F']))
test('精确核算四位小数', () => assert.equal(calc().rows[1].at(-1), '46.9120'))
test('金额筛选一万分之一元', () => assert.deepEqual(skus({ minCost: '42.5001' }), ['B']))
test('组合条件同时成立', () => assert.deepEqual(skus({ drop: '20', minStock: '5', minCost: '42.5' }), ['F']))
test('无命中结果不捏造金额', () => assert.doesNotMatch(calc({ minStock: '99' }).summary.join(''), /合计 \d/u))
test('有合法零值时显示零金额', () => assert.match(calc({ keyword: 'C' }).summary.join(''), /合计 0\.0000 元/u))
test('未知指标异常行去重', () => assert.equal(calc().missing, 3))
test('库存和金额分别核算', () => assert.match(calc().summary.join(''), /合计 31 件。.*合计 89\.6120 元/u))
test('关键词、身份、明细与成本不进入聊天草稿', () => {
  const secret = parse('客户姓名,库存,成本\n合成员工133,100,1.01')
  const result = data.analyze(secret, { ...data.detect(secret.columns), keyword: '合成员工', minCost: '98' })
  assert.doesNotMatch(result.brief, /客户|员工|100|1\.01|101|98|姓名/u)
})
test('无表头推断时可以手选不同列', () => {
  const custom = parse('SKU,X,Y\n001,100,70')
  assert.equal(data.analyze(custom, { previous: 1, current: 2, drop: '29.9' }).rows[0].at(-1), '30.00%')
})
test('大额核算避免浮点舍入', () => {
  const sheet = parse('库存,成本\n999999999999999,999999999999999.9999')
  assert.equal(data.analyze(sheet, data.detect(sheet.columns)).rows[0].at(-1), '999999999999998999900000000000.0001')
})
test('带千位符的输入', () => {
  const sheet = parse('库存,成本\n"1,234","1,002.5"')
  assert.equal(data.analyze(sheet, data.detect(sheet.columns)).rows[0].at(-1), '1237085.0000')
})
const invalid: [string, WorkQuery][] = [
  ['缺少上期列', { previous: undefined, drop: '10' }], ['缺少成本列', { unitCost: undefined, minCost: '5' }],
  ['缺少库存列', { stock: undefined, minStock: '4' }], ['重复映射', { previous: 3 }], ['负值列号', { current: -2 }],
  ['越界列号', { stock: 5 }], ['非整数列号', { current: 1.5 }], ['负降幅', { drop: '-2' }],
  ['无穷', { minCost: 'Infinity' }], ['库存小数', { minStock: '1.5' }], ['降幅过大', { drop: '100.01' }],
  ['成本位数多余', { minCost: '2.55555' }], ['无效千位分隔', { minStock: '1,23' }],
]
for (const [label, arg] of invalid) test('拒绝' + label, () => assert.throws(() => calc(arg)))

test('Office 解析拒绝畸形目录', async () => assert.rejects(office.workbook(utf('PK'))))
test('Office 识别格式与后缀不符', async () => assert.rejects(office.documentText(new Uint8Array(await office.xlsx([['a']]).arrayBuffer()))))
test('Word 导出的正文为 XML 安全文本', async () => {
  const file = office.docx(['标题', '正文<&>'])
  assert.match(await file.text(), /正文&lt;&amp;&gt;/u)
})
test('Excel 导出不创建公式或外链', async () => {
  const file = await office.xlsx([['货号', '值'], ['0001', '=cmd()']]).text()
  assert.doesNotMatch(file, /<f>|TargetMode="External"/u)
  assert.match(file, /inlineStr.*0001.*=cmd\(\)/u)
})
test('限制实际解压量', async () => assert.rejects(office.inflate(deflateSync('a'.repeat(10000)), 'deflate', 100)))
test('PDF 导出中文文字与符号可回读', async () => {
  const input = ['合成汇总 + 详情', 'A | 降幅 ≥ 10%', '库存金额（元）']
  assert.deepEqual(await pdf.read(new Uint8Array(await pdf.report(input).arrayBuffer())), input)
})
test('PDF 多页顺序一致', async () => {
  const input = Array.from({ length: 120 }, (_, i) => '第 ' + i + ' 条')
  assert.deepEqual(await pdf.read(new Uint8Array(await pdf.report(input).arrayBuffer())), input)
})
test('PDF 拒绝非文字文件', async () => assert.rejects(pdf.read(utf('%PDF-1.7\n%%EOF'))))
test('PDF 拒绝加密文件', async () => assert.rejects(pdf.read(utf('%PDF-1.7\n/Encrypt 3 0 R\n%%EOF'))))
test('PDF 不静默截断超长报告', () => assert.throws(() => pdf.report(['x'.repeat(480000)])))
test('浏览器入口无外发、动态执行或持久化调用', () => {
  assert.doesNotMatch(workfileMount, /fetch\(|XMLHttpRequest|localStorage|sessionStorage|innerHTML|indexedDB|<\/script>/iu)
})
