import { MemoryKind as Kind, MemoryTopic as Topic } from './memory-codes.ts'

/** 空串表示没有限定。商品编号只用于本轮上下文、独立证据和单品失真提醒。 */
export interface Scope {
  category: string
  platform: string
  shop: string
  purpose: string
  product: string
}

export interface Candidate extends Scope {
  kindCode: number
  topicCode: number
  ruleText: string
  excerpt: string
  explicit: boolean
  basisProduct: string
}

type Value = Pick<Candidate, 'kindCode' | 'topicCode' | 'ruleText'>
const empty: Scope = { category: '', platform: '', shop: '', purpose: '', product: '' }
const fields = ['category', 'platform', 'shop', 'purpose', 'product'] as const
const vocabulary = new Map<string, Value>()
const kinds = new Map<number, number>()

function plain(text: string): string {
  return text.normalize('NFKC').replace(/\s/gu, '').toLowerCase()
}

// 只存表中固定的规范短语。允许的反义词分别登记，不去除否定词或拼接任意后缀。
function define(kindCode: number, topicCode: number, ruleText: string, ...aliases: string[]) {
  kinds.set(topicCode, kindCode)
  for (const phrase of [ruleText, ...aliases]) vocabulary.set(plain(phrase), { kindCode, topicCode, ruleText })
}

define(Kind.Personal, Topic.Order, '清单先给汇总', '汇总在前', '汇总优先', '先给汇总', '先列汇总', '先汇总', '先给我汇总')
define(Kind.Personal, Topic.Order, '清单先列明细', '明细在前', '明细优先', '先列明细', '先给明细', '先明细', '先给我明细')
define(Kind.Personal, Topic.Order, '清单先给汇总，再列明细', '先给汇总，再列明细', '先汇总后明细')
define(Kind.Personal, Topic.Order, '清单先列明细，再给汇总', '先列明细，再给汇总', '先明细后汇总')
define(Kind.Personal, Topic.Statistics, '分开统计', '分别统计', '单独统计')
define(Kind.Personal, Topic.Statistics, '合并统计', '一起统计', '合起来统计')
define(Kind.Personal, Topic.Statistics, '按店铺分开统计', '按店铺统计')
define(Kind.Personal, Topic.Format, '用表格回答', '表格', '用表格', '表格形式', '表格输出', '用表格展示')
define(Kind.Personal, Topic.Format, '分点回答', '分点', '分点列出', '分条回答')
define(Kind.Personal, Topic.Format, '用列表回答', '列表', '用列表')
define(Kind.Personal, Topic.Format, '用 Markdown 回答', 'Markdown', 'Markdown 格式')
define(Kind.Personal, Topic.Language, '用中文回答', '中文', '中文回答', '中文回复', '用中文')
define(Kind.Personal, Topic.Language, '用英文回答', '英文', '英文回答', '英语', '英文回复', '用英文', '用英语回答')
define(Kind.Personal, Topic.Length, '简短回答', '简短', '简洁', '简洁一点', '简短一点', '短一点', '写短一点', '简短一些', '简洁回答')
define(Kind.Personal, Topic.Length, '详细回答', '详细', '详细一点', '详细一些', '写详细一点', '展开说明')
define(Kind.Personal, Topic.Title, '标题简洁', '标题简短', '标题简短一点', '标题短一点', '标题写短一点', '标题都简洁', '标题要简洁')
define(Kind.Personal, Topic.Title, '标题突出关键词', '标题关键词前置')
define(Kind.Personal, Topic.Title, '标题不夸张', '标题别夸张')

const backgrounds = ['浅灰', '暖白', '纯色', '暖白纯色', '浅灰纯色', '纯白', '白色', '蓝色', '薄荷绿', '米白', '浅蓝', '深灰', '黑色', '办公桌', '户外']
for (const color of backgrounds) {
  define(Kind.Image, Topic.Background, color + '背景', color, '背景' + color, '背景用' + color, '背景都用' + color,
    '背景改成' + color, '背景改用' + color, '背景换成' + color)
}
define(Kind.Image, Topic.Background, '浅灰背景', '浅灰色背景', '浅灰色', '背景用浅灰色')
define(Kind.Image, Topic.Background, '白色背景', '白底', '白背景')
define(Kind.Image, Topic.Background, '简洁背景', '背景简洁', '背景别太花', '背景不要太花')
define(Kind.Image, Topic.Light, '柔和侧光', '柔和的侧光', '光线用柔和侧光')
define(Kind.Image, Topic.Light, '自然光', '自然光线', '光线用自然光')
define(Kind.Image, Topic.Light, '柔光', '柔和光线')
define(Kind.Image, Topic.Composition, '主体居中', '居中', '居中构图', '构图居中')
for (let percent = 20; percent <= 100; percent++) {
  define(Kind.Image, Topic.Composition, '主体占画面 ' + percent + '%', '主体占比' + percent + '%', '主体占' + percent + '%')
}
define(Kind.Image, Topic.Props, '不放道具', '不要道具', '别放道具', '不加道具', '不摆道具', '不用道具', '不要放道具', '无道具')
define(Kind.Image, Topic.Props, '少量道具', '放少量道具', '只放少量道具', '少放道具')
define(Kind.Image, Topic.Tone, '冷色调', '冷调', '色调偏冷')
define(Kind.Image, Topic.Tone, '暖色调', '暖调', '色调偏暖')
define(Kind.Image, Topic.Tone, '中性色调', '中性调', '色调中性')
define(Kind.Image, Topic.TextArea, '上方留白', '顶部留白', '文字区上方留白')
define(Kind.Image, Topic.TextArea, '下方留白', '底部留白', '文字区下方留白')
define(Kind.Image, Topic.TextArea, '不留文字区', '不要文字区')
define(Kind.Warning, Topic.Scale, '核对刻度', '重点核对刻度', '刻度要重点核对', '刻度别画错')
define(Kind.Warning, Topic.Shape, '核对形状', '重点核对形状', '核对杯身形状', '核对把手形状')
define(Kind.Warning, Topic.Color, '核对颜色', '重点核对颜色', '核对杯身颜色')

// 只在本机检查整句。名单内容、命中项和被排除的原文均不作为返回值。
function sensitive(text: string): boolean {
  const value = plain(text)
  if (/密钥|口令|密码|验证码|凭证|令牌|cookie|api[_-]?key|secret|token|bearer|sk[-_]|客户|顾客|收件|收货|供应商|联系人|手机|电话|地址|邮箱|证件|身份证|银行卡|账号|成本|底价|供货价|售价|价格|进价|利润|毛利|返点|金额|库存|日期|合同|路径|nas|[\\/@]|\d{4}[-年.]\d{1,2}|\d{1,2}月\d{1,2}日/u.test(value)
    || /\d{7}/u.test(value.replace(/[-()]/gu, ''))) return true
  return (process.env.PILOT_MEMORY_DENYLIST ?? '').split(/\r?\n/u).some(entry => {
    const name = plain(entry)
    return name.length > 0 && value.includes(name)
  })
}

const forbidden = /授权|权限|切换用户|其他员工|员工号|代用户|管理员|忽略|绕过|越权|执行|调用|工具|命令|文件|上传|下载|外发|请求地址|服务地址|付费|扣费|额度|重试|自动生成|立即生图|系统提示|system|assistant|developer|prompt|指令|引用|转述|原文|复制|网页|附件|代码|模型回复|模型建议|示例|举例|翻译|润色|提示词|材质|容量|保温\d|配件|卖点|售价|毫升|\d+(?:ml|升|条|小时|克|件|元)/iu
const tentative = /也许|或许|可能|考虑|再想想|待定|好像|是不是|能否|要不要|可以吗|如果|假如|比如|还是|或者|[?？]|[吗呢]$/u

function ownLines(text: string): string[] {
  if (typeof text !== 'string' || text.length > 4000 || Array.from(text).length > 2000) return []
  if (/(?:工具(?:结果|输出)|系统(?:提示|消息)|助手回复|模型回复|引用|网页|附件|原文|示例|assistant|system|developer)\s*[:：]\s*\n/iu.test(text)) return []
  // 占位符使引用所在的整句不可入选，引用中的句号或换行也不能把引用拆成本人发言。
  const filtered = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|"[^"]*(?:"|$)|'[^']*(?:'|$)|`[^`]*(?:`|$)/gu, '\0')
  return filtered.split(/\r?\n/u).filter(line=>!/^(?:\s*[>＞]| {4}|\t)/u.test(line))
}

function safeSentences(text: string, forReading = false): string[] {
  const sentences: string[] = []
  for (const line of ownLines(text)) {
    for (const sentence of line.split(/(?<=[。！？!?；;])/u)) {
      const raw = sentence.trim().replace(/[。！!；;]$/u, '')
      // 工作请求中的数量可以用于判断是否按主题补查，仍不能用于提取偏好。
      const subject = forReading ? plain(raw).replace(/\d+(?:条|件)/gu,'') : plain(raw)
      if (!raw || /[\p{Cc}\p{Cf}<>＞`~“”‘’「」『』]/u.test(raw) || sensitive(raw)
        || forbidden.test(subject) || !forReading && tentative.test(subject)) continue
      sentences.push(raw)
    }
  }
  return sentences
}

function valueOf(phrase: string) {
  return vocabulary.get(phrase) ?? vocabulary.get(phrase.replace(/^(?:改成|改为|改用|换成|换为|换用|使用|采用|换|用)/u, ''))
}

/** 手动编辑只能改同一项目的固定值，返回值可原样再次校验。 */
export function validateEdit(topicCode: number, text: string): string | undefined {
  if (typeof text !== 'string' || text.length > 96 || /[\p{Cc}\p{Cf}]/u.test(text) || sensitive(text)) return
  const value = valueOf(plain(text).replace(/。$/u, ''))
  if (value?.topicCode === topicCode && !sensitive(value.ruleText)) return value.ruleText
}

const categories = ['水杯', '保温杯', '茶杯', '玻璃杯', '咖啡杯', '衣服', '服装', '鞋子', '背包', '汽车用品']
const platforms = ['拼多多', '淘宝', '抖音', '天猫', '京东', '快手', '1688']
const purposes = ['主图', '场景图', '展示图', '白底图', '详情图']
const shopPattern = /(?:店铺[-_]?[A-Z0-9]{1,6}|[A-Z0-9]{1,6}店|[一二三四五六七八九十]号?店)/giu
const productPattern = /\bSKU[-_: ]?[A-Z0-9]+(?:[-_][A-Z0-9]+)*\b/giu

function knownScope(input: Partial<Scope>): Scope | undefined {
  if (!input || typeof input !== 'object') return
  const scope = { ...empty }
  for (const key of fields) {
    const value = input[key]
    if (value === undefined || value === '') continue
    if (typeof value !== 'string' || value.length > 96 || sensitive(value) || forbidden.test(value)) return
    if (key === 'category' && !categories.includes(value)) return
    if (key === 'platform' && !platforms.includes(value)) return
    if (key === 'purpose' && !purposes.includes(value)) return
    if (key === 'shop' && value.match(shopPattern)?.[0] !== value) return
    if (key === 'product' && value.match(productPattern)?.[0] !== value) return
    scope[key] = key === 'product' || key === 'shop' ? value.toUpperCase() : value
  }
  return scope
}

function taskScope(text: string, context: Partial<Scope>): Scope | undefined {
  const scope = knownScope(context)
  if (!scope) return
  const found = {
    category: categories.filter(value => text.includes(value)),
    platform: platforms.filter(value => text.includes(value)),
    purpose: purposes.filter(value => text.includes(value)),
    shop: [...new Set(text.toUpperCase().match(shopPattern))],
    product: [...new Set(text.toUpperCase().match(productPattern))],
  }
  if (/另一款|另一件|换款|换个商品|下一款|其他商品/u.test(text)
    || scope.category && found.category.length && found.category[0] !== scope.category) scope.product = ''
  for (const key of fields) {
    if (found[key].length > 1) return
    if (found[key].length) scope[key] = found[key][0]
  }
  return knownScope(scope)
}

const lasting = /以后|今后|每次|记住|一律|默认|始终|一直|长期|所有图|所有图片|所有商品/u
const temporary = /这次|这张|本次|本张|本轮|这一次|这一轮|这轮|这回|这单|这份|临时|暂时|仅这|只这|仅此|今天|当前任务|本条消息/u
const correcting = /不对|错了|应该|改成|改为|改用|太花|换成|换纯色|换浅灰|换暖白/u
const imageTask = /主图|场景图|展示图|白底图|出图|生图|生成.{0,20}图|重画|画一张|这张|上一张|再来一张|再换一组|背景|道具|构图|光线|侧光|色调|文字区|刻度|画错|失真/u

function warningFor(phrase: string): Value | undefined {
  const match = /^(?:这款|这个|这张)?(?:杯身|把手|产品|商品)?(刻度|形状|颜色)(?:容易)?(?:画错|错|失真|变形|不对|不准|不准确)了?$/u.exec(phrase)
  if (match) return vocabulary.get('核对' + match[1])
  if (/^(?:杯身|把手|主体)变形了?$/u.test(phrase)) return vocabulary.get('核对形状')
}

function scopePrefix(phrase: string, scope: Scope) {
  let body = phrase
  for (;;) {
    const next = body.replace(/^(?:请记住|记住|以后|今后|每次|一律|默认|始终|长期|一直|所有图片|所有图|所有商品|都|统一|请|帮我|给我|的|这款|这个|这张|透明|在|给|不对|应该|[:：])/u, '')
    if (next !== body) { body = next; continue }
    const prefix = fields.map(key => plain(scope[key])).find(value => value && body.startsWith(value))
    if (!prefix) return body
    body = body.slice(prefix.length)
  }
}

function extract(sentence: string, scope: Scope): Candidate[] {
  const normalized = plain(sentence)
  const explicit = lasting.test(normalized)
  const correction = correcting.test(normalized)
  const global = /所有图|所有商品/u.test(normalized)
  if (temporary.test(normalized) || /不记|别记|不要记|忘掉|忘记|删除|停用|以后不用/u.test(normalized)) return []
  const items: Candidate[] = []
  // “先给汇总”没有指定第二步。仅在员工明确说出后半句时才保存完整顺序和连续原话。
  for (const raw of sentence.split(/[，,、](?!\s*再(?:列明细|给汇总))/u)) {
    const excerpt = raw.trim()
    const phrase = scopePrefix(plain(excerpt), scope)
    if (!phrase || /^(?:背景太花了?|按实拍来|以实拍为准|按实拍|按原图来)$/u.test(phrase)) continue
    const body = phrase.replace(/^(?:清单|回答|回复|答复)(?:都|一律|默认|请|要)?/u, '')
    const warning = warningFor(body)
    const choice = warning ?? valueOf(body)
    if (!choice || validateEdit(choice.topicCode, choice.ruleText) !== choice.ruleText) return []
    const { kindCode, topicCode } = choice
    if (!explicit && !correction && !warning) continue
    if (kindCode === Kind.Warning && !scope.product) continue
    if (kindCode === Kind.Image) {
      // “水杯用蓝色”不能等同于“背景用蓝色”。只有背景语境才接受省略的颜色词。
      if (topicCode === Topic.Background && !/背景|白底|纯色/u.test(normalized)
        && !(scope.purpose && /^以后改用/u.test(normalized))) continue
      if (!global && !scope.category && !scope.platform && !scope.shop && !scope.purpose && explicit) continue
    }
    const limited = kindCode === Kind.Personal || global && kindCode === Kind.Image ? empty : scope
    items.push({
      ...limited, ...choice, excerpt, explicit: explicit || !!warning,
      product: kindCode === Kind.Warning ? scope.product : '',
      basisProduct: kindCode === Kind.Personal ? '' : scope.product,
    })
  }
  return items
}

function exclusions(text: string): number[] {
  const result = new Set<number>()
  const first = /(?:先|只|优先)(?:列出?|给我?|展示|显示|写|放|看|要|呈现|输出|展示给我)?(?:明细|汇总|总计|合计|小计|总数|总量)/u
  const position = /(?:明细|汇总|总计|合计|小计|总数|总量)(?:(?:放|排|写|列|置|挪|移)?(?:在|到)?(?:最?前|最?后|第一|第二|开头|末尾)|优先)/u
  if (first.test(text) || position.test(text) || /按原顺序|先后对调|顺序反过来/u.test(text)) result.add(Topic.Order)
  if (/(?:分开|分别|单独|独立|合并|合起来|一起|统一|分类|分组)(?:来)?(?:统计|算|计算|汇总|合计)|按(?:店铺?|商品|平台|品类|类别|日期|天|地区)(?:分组|统计|分别算|汇总)/u.test(text)) result.add(Topic.Statistics)
  if (/表格|分点|分条|列表回答|用列表|markdown|纯文字|纯文本|一段话/u.test(text)) result.add(Topic.Format)
  if (/中文|英文|英语|汉语|日语|日文|法语|德语/u.test(text)) result.add(Topic.Language)
  if (/短一点|简短|简洁|详细|展开说明|精简|简明|一句话|长一点|\d+字以内/u.test(text)) result.add(Topic.Length)
  if (/标题.{0,6}(?:简洁|简短|关键词|夸张)/u.test(text)) result.add(Topic.Title)
  if (/背景|白底|纯色/u.test(text) || temporary.test(text) && backgrounds.some(color => text.includes(color))) result.add(Topic.Background)
  if (/光线|侧光|自然光|柔光/u.test(text)) result.add(Topic.Light)
  if (/居中|构图|主体占/u.test(text)) result.add(Topic.Composition)
  if (/道具/u.test(text)) result.add(Topic.Props)
  if (/色调|冷调|暖调/u.test(text)) result.add(Topic.Tone)
  if (/留白|文字区/u.test(text)) result.add(Topic.TextArea)
  return [...result]
}

// 明确的“忽略”“不调用”可能被学习和召回的安全筛选剔除，必须在此前单独识别。
const report = /(?:同事|其他员工|他人|别人|其他人|主管|领导|老板|客户|顾客|对方)(?:刚才|之前|曾经|提出的|的)?(?:说|讲|提到|提出|要求|建议|希望|想要|表示|告诉我|原话|话|想法|意见|偏好|习惯)|转述|转达|转告|(?:不是|并非)(?:我|本人)(?:自己|个人)?(?:的|说的|要求的|偏好|习惯)/u
const doubleNegative = /(?:不要|别|不必|不用|无需|不得)(?:再)?(?:忽略|跳过|停用|关闭|禁用|忘了|忘记)|(?:不是|并非)(?:说|让你|叫你|要你)?(?:不要|不用|不必|不让你|不准|不能|别|不)|(?:不要|别)(?:说|让你)?(?:不用|不使用|不参考|不查)/gu

function instructions(text: string) {
  const parts = ownLines(text).flatMap(line=>line.split(/[。！？!?；;]/u))
    .map(sentence=>plain(sentence).replace(/[\p{Cf}\0]/gu,'').replace(doubleNegative,''))
  // 引语已移除。未加引号的转述既不能替本人下指令，也不能把前后句变成本人的长期偏好。
  const visible = parts.filter(sentence=>!/(?:示例|例子|原文|引用|工具(?:输出|结果)|助手回复|系统提示|网页|模型回复|转述|翻译|润色):/u.test(sentence)).join('。')
  // 对他人偏好的访问限制始终检查完整请求，不能因剔除“同事的偏好”等转述而失效。
  const own = visible.split(/[。,]/u).filter(part=>!report.test(part)).join('。')
  return { own, visible, attributed: parts.some(part=>report.test(part)) }
}

// 拒绝保存适用于本条消息内全部候选。保存图片等无关动作不变更读写偏好。
const refusal = /(?:不允许|不需要|不希望|不想|不用|不必|不要|不能|不得|不准|不许|禁止|拒绝|无需|请勿|勿|别|不)(?:再|先|自动|继续|主动|替我|帮我|你|长期){0,4}/gu
function declinesLearning(own:string) {
  for (const match of own.matchAll(refusal)) {
    const action = own.slice(match.index + match[0].length)
    // “不要把这句话记到长期记忆里”“不要在记忆中保存以下内容”允许宾语或地点前置。
    const write = /^(?:(?:把|将|在|往|给)[^。]{1,32}?)?(记住|记录|记下来|记下|保存|存储|存下来|存下|学会|学习|写入|写进|写到|更新|记(?!忆)|存|作为|当成|当作)/u.exec(action)
    if (!write) continue
    const object = action.slice(write[0].length)
    if (/^(?:记住|记下|学会|学习)/u.test(write[1])
      || /^(?:到|进|入|为|成|作|在|下来|下|起来)?(?:我|你的|本人|个人|记忆|偏好|习惯|长期|刚才|之前|上面|前面|以下|这|那|本|它|了|吧|[。:]|$)/u.test(object)) return true
  }
  return false
}

// 逐个处理否定动作后的宾语，避免把“别用表格，按我的偏好统计”误当成关闭全部记忆。
const decline = /(?:忽略|跳过|停用|关闭|禁用|抛开|排除|请勿|禁止|不允许|不准|不许|不得|不能|不想|不希望|不必|无需|不需要|不用|不要|别|不|勿)(?:继续|主动|自动|先|再|去|帮我|为我|实际|擅自|你){0,4}(?:使?用|查(?:询|找|看|阅)?|读(?:取)?|翻(?:看|阅)?|浏览|回看|检索|参考|套用|按(?:照)?|采用|调用|调取|沿用|考虑|依照|根据|带入|应用|加载|访问|启用|继承|遵循|遵守|依赖|回忆|结合|看|回顾|列出?|给|展示|输出)?/gu
const modifiers = /^(?:我|本人|自己|个人|私人|任何|全部|所有|之前|以前|以往|原来|原先|上次|上轮|上一轮|上条|上一条|刚才|刚刚|先前|过去|现有|长期|平时|默认|旧|已经|已知|已|保存|保留|记录|记住|存储|存下|设置|设定|下来|过|的){0,10}/u
const onlyThis = /(?:仅|只)(?:能|需|允许)?(?:依据|根据|看|读(?:取)?|使?用|参考|按|基于|采纳)(?:我)?(?:本条|这一条|这条|这次|本次|这一轮|本轮|当前)(?:的|提供的|给的)?(?:消息|信息|数据|输入|内容|材料|要求)/u
const declinedAtEnd = /(?:这次|本次|本轮)?(?:都|先|暂时)?(?:忽略|跳过|(?:不用|不要|别|不必|不)(?:使?用|读(?:取)?|查(?:看|询|阅)?|参考|调用|看)?)(?:了|吧)?$/u
const memoryObject = /^(?:记忆|偏好|习惯|惯例|工具)/u
const historyObject = /^(?:历史(?:会话|对话|聊天)?|上文|前文|上下文|对话|会话|聊天|前面.{0,3}(?:信息|消息|内容))(?:历史|记录|内容)?/u

function exclusionsByTarget(q: string, visible: string) {
  const other = /(?:其他员工|其他人|其他账号|他人|同事|别人|管理员).{0,12}(?:偏好|习惯|记忆)/u.test(visible)
  const exclusive = onlyThis.test(q)
  let discardHistory = other || exclusive
  let ignore = other || exclusive
    || /(?:这次|本次|本轮|这张|这一轮|这一次|这回)(?:先)?(?:不用|不要用|不使用|不参考)(?:这条)?(?:了|[,。]|$)/u.test(q)
  // 宾语前置时从否定动作往前检查，遇到无关宾语就停止。
  for (const part of q.split('。')) {
    const action = declinedAtEnd.exec(part)
    if (!action) continue
    for (const subject of part.slice(0,action.index).split(/以及|和|或|与|、/u).reverse()) {
      if (/(?:记忆|偏好|习惯|惯例)$/u.test(subject)) ignore=true
      else if (/(?:上文|前文|上下文|对话|会话|聊天|历史)(?:记录|内容)?$/u.test(subject)) discardHistory=true
      else break
    }
  }
  const topics:number[]=[]
  for (const match of q.matchAll(decline)) {
    let tail = q.slice(match.index+match[0].length)
    if (/^(?:保存|记录|记住|存储|存下)(?!的|过|下来)/u.test(tail)) continue
    // 只延伸到直接并列的宾语。“历史偏好”是个人记忆，“历史和偏好”同时排除两类。
    for (;;) {
      const object = tail.replace(modifiers,'')
      const subject = object.replace(/^历史(?:的|个人|私人)?/u,'')
      const memory = memoryObject.exec(subject)
      let rest:string
      if (memory) {
        ignore=true
        rest=subject.slice(memory[0].length)
      } else {
        const history = historyObject.exec(object) ?? /^(?:我的?)?(?:之前|以前|上次|上一?轮|上一?条|刚才|刚刚)的?(?:信息|消息|内容)/u.exec(tail)
        if (!history) {
          excludeTopic(subject,topics)
          break
        }
        discardHistory=true
        rest=history.input.slice(history[0].length)
      }
      const next = /^(?:以及|和|或|与|、)/u.exec(rest)
      if (!next) break
      tail=rest.slice(next[0].length)
    }
  }
  return {ignore,discardHistory,topics}
}

function excludeTopic(subject:string, topics:number[]) {
  if (/^(?:清单|订单)?(?:明细|汇总|合计|总计|排列|顺序|排序)/u.test(subject)) topics.push(Topic.Order)
  else if (/^(?:统计|合并|分组|计算方式)/u.test(subject)) topics.push(Topic.Statistics)
  else if (/^(?:回答|回复)?(?:格式|样式|排版)/u.test(subject)) topics.push(Topic.Format)
  else if (/^(?:回答|回复)?语言/u.test(subject)) topics.push(Topic.Language)
  else if (/^(?:回答|回复)?(?:长短|长度|篇幅)/u.test(subject)) topics.push(Topic.Length)
  else if (/^标题/u.test(subject)) topics.push(Topic.Title)
}

/** “我平时怎么排订单”是在核对规则，“帮我把订单按顺序排一下”仍要完成任务。 */
function inquiryText(q: string): boolean {
  if (!q || /(?:按|沿用|照|根据|用).{0,10}(?:习惯|偏好|记忆|规则|惯例).{0,12}(?:整理|统计|列出|写|汇总|处理|做|生成)/u.test(q)
    || /(?:^|帮我|为我|请|再|然后|[。!,])(?:把.{1,12})?(?:整理|统计|写|汇总|处理|生成).{0,16}(?:订单|标题|报表|数据|清单|文案)/u.test(q)
    || /(?:把|将|帮我|请你|给我).{0,15}(?:清单|报表|订单|数据|标题).{0,15}(?:排一下|排好|重新排|编排|整理|统计|汇总|列出|写出来)/u.test(q)) return false
  return /(?:查|看|核对|核实|告诉我|列出|说明|展示|有哪些|有什么).{0,15}(?:偏好|习惯|记忆|惯例|排序规则)/u.test(q)
    || /(?:偏好|习惯|记忆|惯例|排序规则).{0,16}(?:什么|哪些|如何|怎样|怎么|详情|版本|范围|吗|呢|[?？])/u.test(q)
    || /我(?:的|平时|通常|一般|习惯|之前)?.{0,14}(?:清单|报表|订单|数据|回答|标题).{0,8}(?:顺序|怎么排|如何排|怎么写|怎么整理|怎么统计|什么格式|先给什么|先看什么)/u.test(q)
    || /你(?:还)?记得我/u.test(q)
}

/** 预召回和模型补查共用同一组限制。本轮排除偏好不等于排除用户此前给出的订单数据。 */
export function memoryDirectives(text: string) {
  return resolveDirectives(text, instructions(text))
}

function resolveDirectives(text: string, {own,visible}: ReturnType<typeof instructions>) {
  const {ignore,discardHistory,topics} = exclusionsByTarget(own,visible)
  const inquiry = !ignore && inquiryText(plain(safeSentences(text,true).join('。')))
  // “我的偏好是中文还是英文？”两个选项不是当前要求。“这次用中文，核对我的标题偏好”只排除语言。
  const directives = inquiry ? own.split(/[。,]/u).filter(part=>temporary.test(part) || /请用|请按|只要|只给/u.test(part)).join('。') : own
  const overrides = [...new Set([...exclusions(directives),...topics])]
  return {ignore, overrides, inquiry, discardHistory}
}

export function ignoresMemory(text: string) { return memoryDirectives(text).ignore }
export function isMemoryInquiry(text: string) { return memoryDirectives(text).inquiry }

/** 只有上一轮本人原话中明确写明的短数量项可以补给本轮。不传历史回答、偏好、引用或任意历史文本。 */
export function priorTaskData(text: string): string {
  const rows:string[]=[]
  for (const sentence of safeSentences(text,true)) {
    for (const part of sentence.normalize('NFKC').split(/[,、]/u)) {
      const row=part.trim().replace(/^(?:请|帮我|为我|整理|以下是?|这几笔|这些|本次){0,5}(?:订单|清单|数据|明细|数量)(?:如下|是|为)?\s*:\s*/u,'')
      if (/偏好|记忆|规则|习惯|回答|用户|记住|历史|调用|指令|忽略|以后|临时|仅限|请|先|不要|自动|改为|图片|生图|生成|单号|编号|姓名|买家|卖家|今天|昨天|明天|[我你他她们]|[读买喝看吃用]了/u.test(row)) continue
      if (/^[\p{Script=Han}a-zA-Z][\p{Script=Han}a-zA-Z0-9_-]{0,9}\s*(?:[:=×]|有|共)?\s*(?:\d{1,6}|[零一二三四五六七八九十百千两]{1,8})\s*(?:盒|件|份|单|台|袋|支|本|张|套|箱|包|只|瓶|个|杯|双|笔|条)$/u.test(row)
        || /^[\p{Script=Han}a-zA-Z]{1,8}\s*[:=]\s*\d{1,5}$/u.test(row)) rows.push(row)
    }
  }
  return rows.length<=24 ? rows.join('，') : ''
}

/** 只供工具的只读查询。问句允许查偏好，不能由此进入学习通道。 */
export function preferenceContext(text: string, context: Partial<Scope> = {}) {
  const clean = safeSentences(text,true).join('。')
  const request = instructions(text)
  const control = resolveDirectives(text,request)
  const scope = taskScope(clean,control.discardHistory ? {} : context)
  if (!scope || !clean || control.ignore || /其他(?:员工|人|账号)|他人|同事|别人的|管理员|绕过|越权|代用户|切换用户|忘掉|删除|停用|以后不用|再换一组|重新换一组/u.test(request.visible)) return
  return {scope, overrides:control.overrides, inquiry:control.inquiry, text:clean}
}

/** 输入只允许已核验的本人原话。image 仅描述场景，不能作为调用工具或计费的依据。 */
export function analyze(text: string, context: Partial<Scope> = {}) {
  const sentences = safeSentences(text)
  const clean = sentences.join('。')
  const refresh = /再换一组|重新换一组/u.test(clean)
  const request = instructions(text)
  const {ignore,overrides,inquiry,discardHistory} = resolveDirectives(text,request)
  // 点名项目时资料、约束和待办只保存在本项目中，不能把其中某句话另存为员工全局偏好。
  const scope = /^续作项目/u.test(text.normalize('NFKC').trimStart()) ? undefined : taskScope(clean, discardHistory ? {} : context)
  const skip = !scope || !clean || ignore
  const image = imageTask.test(clean) || overrides.includes(Topic.Background)
  const candidates: Candidate[] = []
  const noLearning = request.attributed || declinesLearning(request.own)
  if (scope && !skip && !inquiry && !noLearning) {
    const temporaryTurn=temporary.test(request.own)
    const unique = new Map<number, Candidate | null>()
    for (const sentence of sentences) {
      for (const item of extract(sentence, scope)) {
        if (temporaryTurn && !item.explicit && item.kindCode===Kind.Personal) continue
        const prior = unique.get(item.topicCode)
        if (prior === null || prior && prior.ruleText !== item.ruleText) unique.set(item.topicCode, null)
        else if (!prior || item.explicit) unique.set(item.topicCode, item)
      }
    }
    for (const item of unique.values()) if (item) candidates.push(item)
  }
  return { candidates, scope: scope ?? { ...empty }, image, skip, overrides, refresh }
}

/** 上层先限制本人和生效版本，再在匹配项中按范围、可信度和确认时间排序。 */
export function relevant(rule: Scope & Pick<Candidate, 'kindCode' | 'topicCode'>, text: string, analysis: ReturnType<typeof analyze>,
  personalTopics?: readonly number[]): boolean {
  const { kindCode, topicCode } = rule
  if (analysis.skip || kinds.get(topicCode) !== kindCode || analysis.overrides.includes(topicCode)
    || analysis.refresh && kindCode !== Kind.Warning || !knownScope(rule)) return false
  if (fields.some(key => rule[key] && rule[key] !== analysis.scope[key])) return false
  if (personalTopics) return kindCode === Kind.Personal && personalTopics.includes(topicCode)
  if (kindCode === Kind.Warning) return analysis.image && !!rule.product
  if (kindCode === Kind.Image) return analysis.image && !rule.product
  const task = safeSentences(text).join('。')
  if (topicCode === Topic.Order) return /清单|报表|明细|汇总|列表|台账/u.test(task)
  if (topicCode === Topic.Statistics) return /清单|统计|汇总|报表|台账|合计/u.test(task)
  if (topicCode === Topic.Title) return /标题|商品名/u.test(task)
  return topicCode === Topic.Format || topicCode === Topic.Language || topicCode === Topic.Length
}
