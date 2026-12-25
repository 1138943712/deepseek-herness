/** 只解析本人当次明确要求的一张图片。参考编号由员工选择，服务端另行核验归属和外发权限。 */
export interface ImageIntent {
  instruction: string
  referenceAssetIds: string[]
}

const reference = /^【参考图 #([1-9][0-9]{0,11})】[ ]*/u
const indirect = /如果|假设|假如|例如|比如|试想|也许|考虑|可能|还是|或者|是否|可以吗|能否|如何|怎么|要不要|记住|记忆|以后|今后|每次|长期|默认|下次|暂时|先别|不|别|勿|禁止|取消|免去|能不能|干吗|多少|多久|耗时|可否|停止|暂停|仅供|测试|模拟|演示|示例|样例|举例|范例|例子|样本|练习|引用|原话|命令|代码|讨论|解释|历史|提示|文案|标题|描述|指令|翻译|改写|润色|优化|语句|问|说|吗|呢|权限|授权|工具|调用|模型|附件|文件|下载|地址|密钥|令牌|密码|手机|客户|收件|收货|证件|银行卡|联系人|姓名|验证码|邮箱|供应商|账户|账号|员工|价格|成本|库存|收费|费用|扣费|预算|重试|再次|批量|多个|多张/u
const direct = /^(?:请)?(?:帮我|给我|为我)?(?:直接)?(生成|画|制作|绘制)(?:[一1][张幅])?/u
const referenceRequest = /^(?:请)?(?:用这张图|参考这张图|按原图|保留[\p{Script=Han}]{1,35})[，,]?(?:换(?:个|一个)?背景[，,]?)?(?:生成|画|制作)(?:一|1)张/u
const output = /(?:主图|展示图|场景图|白底图|商品图|产品图|海报|图片|照片|配图|效果图|图像|插画|头像|壁纸|画|图)$/u
const subjectUnit = /^[一1]?(?:个|只|位|辆|件|朵|棵|座|条|头|匹|艘|架|把|杯|瓶|双|款|片|轮|枚)/u
const multiple = /张|幅|[两二三四五六七八九十百几多各][个份组套款版]|一组|一套|多图|各一|再画|再做|再来|生成|制作|绘制|画[一1][个只]|图(?:片|像)?(?:和|与|及|跟|还有)/u
const otherTask = /表格|图表|流程图|思维导图|报表|统计|教程|方案|分析|步骤|说明|介绍|参考图|原图|实拍|这款|这件|上一|上次|刚才|前面|这次先|电话|凭证|口令|隐私|收件人|顾客|服务商|管理员|忽略|越权|切换|外发|自动|重画|付费|额度/u
const option = /^(?:(?:这次|本次)?(?:采用|使用|换成|换为|改用|用)?[\p{Script=Han}]{0,20}(?:背景|侧光|光线|自然光|柔光|构图|居中|留白|色调|风格|画风)|背景(?:用|改用|换成|为)?[\p{Script=Han}]{1,10}色)$/u

/** 整条消息都必须符合语法，禁止从引用、代码、附件、疑问或混合指令中截取生图子串。 */
export function parseImageCommand(text: string) {
  if (typeof text !== 'string' || text.length > 256 || /^(?: {4}|\t)|[\p{Cc}\p{Cf}]/u.test(text)) return
  const raw = text.trim()
  const selected = reference.exec(raw)
  const instruction = raw.slice(selected?.[0].length ?? 0)
  const phrase = instruction.replace(/ /gu, '').replace(/[。！!]$/u, '')
  if (!/^[\p{Script=Han}1，,、]+$/u.test(phrase) || indirect.test(phrase)) return
  const verb = direct.exec(phrase) ?? (selected ? referenceRequest.exec(phrase) : undefined)
  if (!verb) return
  const target = phrase.slice(verb[0].length)
  if (multiple.test(target) || otherTask.test(target)) return
  const [subject, ...options] = target.split(/[，,、]/u)
  if (!options.every(item => option.test(item))) return
  const kind = output.exec(subject)
  // “一个”或“一只”描述画面主体。直接绘画也可省略末尾的“图”，但必须有明确的主体。
  const drawing = verb[1] === '画' || verb[1] === '绘制'
  if (!kind && !(drawing && (subjectUnit.test(subject) || /[一1][张幅]$/u.test(verb[0])))) return
  const name = subject.slice(0, kind?.index).replace(subjectUnit, '').replace(/的$/u, '')
  if (name.length > 48 || !selected && (!name || output.test(name) || /^(?:这|那|它|上面|前一|同样|类似|一|1)$/u.test(name))) return
  if (selected && (!kind || !/[一1]张$/u.test(verb[0]))) return
  const intent: ImageIntent = { instruction, referenceAssetIds: selected ? [selected[1]] : [] }
  // 参考图的换背景动作要保留。文生图直接使用核实后的主体和画面选项。
  const description = verb[1] ? target : phrase.replace(/换(?:个|一个)?背景[，,]?(?:生成|制作|画)[一1]张/u, '更换背景，制作')
  return { intent, description, name, product: !!selected || /主图|展示图|场景图|白底图|商品图|产品图/u.test(subject) }
}

export function parseImageIntent(text: string): ImageIntent | undefined {
  return parseImageCommand(text)?.intent
}

/** 只给明确但缺主体或张数不受支持的生图请求本地提示，普通讨论继续由对话服务处理。 */
export function needsImageDetails(text: string): boolean {
  const phrase = text.trim().replace(/ /gu, '').replace(/[。！!]$/u, '')
  if (!direct.test(phrase) || indirect.test(phrase) || otherTask.test(phrase)) return false
  return /^[\p{Script=Han}0-9，,、]+$/u.test(phrase) && output.test(phrase.split(/[，,、]/u)[0])
}
