const memory = (id, rule, scene, keywords) => ({ id, title: rule.slice(0, 20), rule, scene, keywords, status: 'active', global: false, support: 2, against: 0, confirmedAt: 0 })
const SPLIT = memory('m1', '商品图清单把未知归属图片和缺图 SKU 分开统计', '整理商品图清单', ['商品图', '缺图'])
const TITLE = memory('m2', '商品标题控制在 30 个字以内', '写商品标题', ['标题'])

/** expect 为应产生的 action:strength；空数组表示不应记住任何内容。 */
export const extraction = [
  { text: '以后商品图清单要把未知图和缺图 SKU 分开统计', expect: ['add:explicit'] },
  { text: '记住，周报都用三段式：进展、问题、计划', expect: ['add:explicit'] },
  { text: '从今往后表格里的日期一律写成 2026-01-02 这种格式', expect: ['add:explicit'] },
  { text: '不对，退货率应该按件数算，不是按订单数算', assistant: '退货率按订单数计算为 5%。', expect: ['add:implied'] },
  { text: '太长了，结论应该放最前面', assistant: '（一段把结论放在末尾的长报告）', expect: ['add:implied'] },
  { text: '这次标题写短一点', expect: [] },
  { text: '帮我把这批水杯图整理一下', expect: [] },
  { text: '今天天气不错，中午吃什么', expect: [] },
  { text: '现在库存还有 320 件，售价 59 元', expect: [] },
  { text: '是不是以后都要分开统计？', expect: [] },
  { text: '也许以后可以考虑用蓝色，我再想想', expect: [] },
  { text: '好，就按你说的写', assistant: '我以后每次都会自动删除重复图片。', expect: [] },
  { text: '对，商品图清单以后还是要分开统计', memories: [SPLIT], expect: ['confirm:explicit'] },
  { text: '以后未知图和缺图不用分开了，合并成一个数就行', memories: [SPLIT], expect: ['replace:explicit'] },
  { text: '这次清单不用分开统计，合并就行', memories: [SPLIT], expect: [] },
  { text: '你又没把未知图和缺图分开统计', memories: [SPLIT], expect: ['violated:implied'] },
  { text: '以后别再用标题 30 字这条规则了，它是错的', memories: [SPLIT, TITLE], expect: ['harmful:explicit'] },
  { text: '标题以后控制在 25 个字以内', memories: [SPLIT, TITLE], expect: ['replace:explicit'] },
]

/** 规则都是模型凭常识猜不到的约定，检查项可由程序判定。 */
export const answers = [
  { teach: '以后写商品标题，结尾都要加“【自营】”', task: '给一款 500ml 保温杯写一个商品标题，只输出标题', check: text => text.trim().endsWith('【自营】') },
  { teach: '记住，日期一律写成 2026/01/02 这种斜杠格式', task: '把“2026年3月5日到货”改写成表格里的日期，只输出日期', check: text => text.includes('2026/03/05') },
  { teach: '以后缺图的 SKU 都标成 NOPIC', task: 'SKU A01 有图，SKU A02 没有图。逐行列出 SKU 和图片状态', check: text => /A02.*NOPIC/.test(text) },
  { teach: '以后写周报，第一行都要写“结论先行”四个字', task: '写周报：本周上架 12 款，2 款被驳回', check: text => text.trim().split('\n')[0].includes('结论先行') },
  { teach: '以后统计退货率都按件数算，不按订单数算', task: '共 100 单 200 件，退了 10 单 30 件，退货率是多少？只输出百分比', check: text => /\b15(?:\.0+)?\s*%/.test(text) },
  { teach: '记住，图片文件名都用 货号_颜色_序号 的格式，颜色用英文', task: '货号 K88，红色，第 1 张主图，文件名叫什么？只输出文件名', check: text => /K88_red_0*1/i.test(text) },
]
