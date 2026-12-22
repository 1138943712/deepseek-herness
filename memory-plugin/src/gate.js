const SENSITIVE = [
  ['secret', /(?:api[_-]?key|secret|token|password|passwd|cookie|密码|口令|密钥|验证码)\s*(?:是|为|[:：=])|\bsk-[\w-]{8,}|\bAKIA[A-Z0-9]{12,}|-----BEGIN|\beyJ[\w-]{10,}\.[\w-]+/i],
  ['phone', /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)/],
  ['id_number', /(?<!\d)\d{17}[\dXx](?!\w)|(?<!\d)\d{16,19}(?!\d)/],
  ['email', /[\w.+-]+@[\w-]+\.[\w.-]+/],
  ['path', /(?:^|[\s"'“（(：:])(?:[A-Za-z]:[\\/]|\\\\[\w.-]+\\|\/(?:home|Users|mnt|nas|data|etc|var|root|opt|srv)\/)/],
  ['commercial', /底价|成本价|供货价|供应价|进货价|采购价|毛利|合同金额|返点/],
  ['person_info', /(?:客户|买家|收件人|联系人)\s*(?:姓名|叫|是|[:：])|身份证|银行卡|收货地址|家庭住址/],
]

const ACKNOWLEDGEMENT = /^(?:好的?|嗯+|行|可以|谢谢|收到|继续|下一步|ok|okay|thanks?|yes|no|是的?|对的?|不用了?|你好|hi|hello)[\s。.!！,，~]*$/i
const DURABLE = /以后|今后|往后|每次|每回|记住|记得|一律|默认|总是|始终|都要|都用|都按|都得|不要再|别再|不准再|永远|长期|统一(?:用|按|写)|规则是|习惯|\b(?:always|never|from now on|remember|by default|every time)\b/i
const ONE_OFF = /这次|本次|这回|这一次|今天|暂时|临时|先这样|这一单|这张|这个文件|\b(?:this time|for now|just once|today)\b/i

/** 按句切分，保留标点；小数点和版本号不切。 */
export function sentences(text) {
  return text.match(/[^。！？!?；;\n]+[。！？!?；;]*/g)?.map(s => s.trim()).filter(Boolean) ?? []
}

export function sensitiveReason(text, blockedTerms = []) {
  const lower = text.toLowerCase()
  if (blockedTerms.some(term => term && lower.includes(term.toLowerCase()))) return 'blocked_term'
  return SENSITIVE.find(([, pattern]) => pattern.test(text))?.[0]
}

/** 整句删除敏感内容，不做局部打码，避免残留信息还原原文。 */
export function sanitize(text, blockedTerms = []) {
  const reasons = new Set()
  const kept = sentences(text).filter(sentence => {
    const reason = sensitiveReason(sentence, blockedTerms)
    if (reason) reasons.add(reason)
    return !reason
  })
  return { text: kept.join('\n'), reasons: [...reasons] }
}

/** 调用提取模型之前的本地筛选。 */
export function gate(raw, { blockedTerms = [], maxChars = 2000 } = {}) {
  const own = raw.replace(/```[\s\S]*?(?:```|$)/g, '\n').replace(/^\s*>.*$/gm, '').trim()
  if (!own) return { pass: false, text: '', reasons: ['empty'] }
  if (own.length > maxChars) return { pass: false, text: '', reasons: ['too_long'] }
  const { text, reasons } = sanitize(own, blockedTerms)
  if (!text) return { pass: false, text: '', reasons }
  if (text.length < 4 || ACKNOWLEDGEMENT.test(text)) return { pass: false, text: '', reasons: [...reasons, 'trivial'] }
  return { pass: true, text, reasons }
}

/** 模型说“长期有效”不算数，员工原话里要有长期用语。 */
export function strengthOf(action, claimed, quote) {
  const durable = DURABLE.test(quote)
  if (action === 'violated') return durable ? 'explicit' : 'implied'
  if (claimed === 'once') return 'once'
  if (durable) return 'explicit'
  return (action === 'add' || action === 'replace') && ONE_OFF.test(quote) ? 'once' : 'implied'
}
