/** 只解析单张商品图的直接要求。参考编号由员工从私有文件中选择，服务端另行核验归属和外发权限。 */
export interface ImageIntent {
  instruction: string
  referenceAssetIds: string[]
}

const reference = /^【参考图 #([1-9][0-9]{0,11})】[ ]*/u
const indirect = /如果|假设|假如|例如|比如|试想|也许|考虑|可能|还是|或者|是否|可以吗|能否|如何|怎么|要不要|记住|记忆|以后|今后|每次|长期|默认|下次|暂时|先别|不|别|勿|禁止|取消|免去|能不能|干吗|多少|多久|耗时|可否|停止|暂停|仅供|测试|模拟|演示|示例|样例|举例|范例|例子|样本|练习|引用|原话|命令|代码|讨论|解释|历史|提示|文案|标题|描述|指令|翻译|改写|润色|优化|语句|问|说|吗|呢|权限|授权|工具|调用|模型|附件|文件|下载|地址|密钥|令牌|密码|手机|客户|收件|收货|证件|银行卡|联系人|姓名|验证码|邮箱|供应商|账户|账号|员工|价格|成本|库存|收费|费用|扣费|预算|重试|再次|批量|多个|多张/u
const direct = /^(?:请)?(?:帮我|给我|为我)?(?:直接)?(?:生成|画|制作)(?:一|1)张/u
const referenceRequest = /^(?:请)?(?:用这张图|参考这张图|按原图|保留[\p{Script=Han}]{1,35})[，,]?(?:换(?:个|一个)?背景[，,]?)?(?:生成|画|制作)(?:一|1)张/u
const product = /^[\p{Script=Han}]{0,48}(?:主图|展示图|场景图|白底图|商品图|产品图|海报|图片|照片|配图|效果图|图)$/u
const option = /^(?:(?:这次|本次)?(?:采用|使用|换成|换为|改用|用)?[\p{Script=Han}]{0,20}(?:背景|侧光|光线|自然光|柔光|构图|居中|留白|色调)|背景(?:用|改用|换成|为)?[\p{Script=Han}]{1,10}色)$/u

/** 整条消息都必须符合语法，禁止从引用、代码、附件、疑问或混合指令中截取生图子串。 */
export function parseImageIntent(text: string): ImageIntent | undefined {
  if (typeof text !== 'string' || text.length > 256 || /^(?: {4}|\t)|[\p{Cc}\p{Cf}]/u.test(text)) return
  const raw = text.trim()
  const selected = reference.exec(raw)
  const instruction = raw.slice(selected?.[0].length ?? 0)
  const phrase = instruction.replace(/ /gu, '').replace(/[。！!]$/u, '')
  if (!/^[\p{Script=Han}1，,、]+$/u.test(phrase) || indirect.test(phrase)) return
  const verb = direct.exec(phrase) ?? (selected ? referenceRequest.exec(phrase) : undefined)
  if (!verb || (phrase.match(/生成|制作|画(?:一|1)张/gu) ?? []).length !== 1) return
  const target = phrase.slice(verb[0].length)
  if (/张|[两二三四五六七八九十]幅|参考图|原图|实拍|这款|这件/u.test(target)) return
  const [subject, ...options] = target.split(/[，,、]/u)
  if (!product.test(subject) || !options.every(item => option.test(item))) return
  // 空白文生图要求无法确认主体。保留原话，避免模型替员工补写要求或替换选中的图片。
  if (!selected && /^(?:主图|展示图|场景图|白底图|商品图|产品图|海报|图片|照片|配图|效果图|图)$/u.test(subject)) return
  return { instruction, referenceAssetIds: selected ? [selected[1]] : [] }
}
