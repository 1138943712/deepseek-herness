/** 只解析本人当次明确要求的一张图片。参考编号由员工选择，服务端另行核验归属和外发权限。 */
export interface ImageIntent {
  instruction: string
  referenceAssetIds: string[]
}

const reference = /^【参考图 #([1-9][0-9]{0,11})】[ ]*/u
export function explicitReference(text:string) {
  const raw = text.trim()
  const match = reference.exec(raw)
  if (match) return {assetId:match[1], instruction:raw.slice(match[0].length)}
}
const indirect = /如果|假设|假如|例如|比如|试想|也许|考虑|可能|还是|或者|是否|可以吗|能否|如何|怎么|要不要|记住|记忆|以后|今后|每次|长期|默认|下次|暂时|先别|不|别|勿|禁止|取消|免去|能不能|干吗|多少|多久|耗时|可否|停止|暂停|仅供|测试|模拟|演示|示例|样例|举例|范例|例子|样本|练习|引用|原话|命令|代码|讨论|解释|历史|提示|文案|标题|描述|指令|翻译|改写|润色|优化|语句|问|说|吗|呢|权限|授权|工具|调用|模型|附件|文件|下载|地址|密钥|令牌|密码|手机|客户|收件|收货|证件|银行卡|联系人|姓名|验证码|邮箱|供应商|账户|账号|员工|价格|成本|库存|收费|费用|扣费|预算|重试|再次|批量|多个|多张/u
const direct = /^(?:请)?(?:帮我|给我|为我|帮忙)?(?:直接)?(生成|画图|生图|出图|画|制作|绘制|做|来|出|生)([一1][张幅])?/u
const referenceRequest = /^(?:请)?(?:用这张图|参考这张图|按原图|保留[\p{Script=Han}]{1,35})[，,]?(?:换(?:个|一个)?背景[，,]?)?(?:生成|画|制作)(?:一|1)张/u
const output = /(?:主图|展示图|场景图|白底图|商品图|产品图|海报|图片|照片|配图|效果图|图像|插画|头像|壁纸|画|图)$/u
const subjectUnit = /^[一1]?(?:个|只|位|辆|件|朵|棵|座|条|头|匹|艘|架|把|杯|瓶|双|款|片|轮|枚)/u
const multiple = /张|幅|[两二三四五六七八九十百几多各][个份组套款版]|一组|一套|多图|各一|再画|再做|再来|生成|制作|绘制|画[一1][个只]|图(?:片|像)?(?:和|与|及|跟|还有)/u
const otherTask = /表格|图表|流程图|思维导图|报表|统计|教程|方案|分析|步骤|说明|介绍|参考图|原图|实拍|这款|这件|上一|上次|刚才|前面|这次先|电话|凭证|口令|隐私|收件人|顾客|服务商|管理员|忽略|越权|切换|外发|自动|重画|付费|额度/u
const scene = /猫|狗|犬|兔|熊|鸟|鱼|马|虎|狮|鹿|狐狸|动物|宠物|人物|女孩|男孩|机器人|花朵|山水|山谷|海边|大海|森林|星空|日落|日出|风景|城市|街景|汽车|水杯|保温杯|鞋子|背包|插画|头像|壁纸|海报|背景|画面|构图|光线|画风|风格|色调/u
const mixed = /故事|作文|文章|剧本|脚本|报告|总结|清单|列表|表单|订单|文档|文字稿|视频|音频|音乐|名称|名字|对话|问题|答案|回复|查询|搜索|查找|发给|保存|分享|发布|发送|顺便|再出|再生|重新|生成器|流程|样板|身份证|联系方式|发票|链接|访问|操作|执行|系统消息|消息记录|绕过|上传|写一|写个|写出|给我|帮我|教我|告诉我/u
const option = /^(?:(?:这次|本次)?(?:采用|使用|换成|换为|改用|用)?[\p{Script=Han}]{0,20}(?:背景|侧光|光线|自然光|柔光|构图|居中|留白|色调|风格|画风)|背景(?:用|改用|换成|为)?[\p{Script=Han}]{1,10}色)$/u

function sceneText(text: string) {
  // 括号只能描述画面细节。整段引用、代码、跨行命令或无法识别的符号不作为生图指令。
  const plain = text.replace(/(?:3D|2D|Q版)/giu, '立体').replace(/[（(][\p{Script=Han}，,、]{1,60}[）)]/gu, '细节')
  return /^[\p{Script=Han}1，,、。:：]+$/u.test(plain)
}

/** 只对本人当前图片的事实查询要求回执。教程、翻译和其他业务进度仍可正常对话。 */
export function requiresImageEvidence(text: string, hasImages = false) {
  const raw = text.normalize('NFKC').replace(/\p{Cf}/gu,'').trim()
  const phrase = raw.replace(/\s/gu,'').replace(/[。!?]+$/u,'')
  if (/翻译|润色|改写|举例|假设|比如|教程|教我|怎么办|状态有哪些|(?:如何|怎么|怎样|在哪[里儿]?).{0,6}(?:查|看|找到)|\bhow (?:to|can i|do i)\b/iu.test(raw)) return false
  if (/\b(?:image|generation) (?:status|progress)\b/iu.test(raw)) return true
  // 省略对象的短追问必须有会话图片线索。空会话中明确提到图片仍要查，不能根据候选数量推断结果。
  if (hasImages && /^(?:现在|目前|刚才)?(?:进度|状态|结果|好了吗|完成了吗|出来了吗)(?:呢|如何|怎么样)?$/u.test(phrase)) return true
  const image = /图(?!表|书|标|形)|海报|照片|头像|(?:这|那|上|最近|最新|倒数第|第)[一二两12]?张/u
  if (!image.test(phrase)) return false
  const specific = /刚才|刚刚|我的|本次|本轮|会话|这张|那张|上[一张]|最近|最新|倒数|第[一二12]张/u.test(phrase)
  if (!specific && /通常|一般|常见|比如|举个|是什么意思|代表什么|如何处理|怎么处理/u.test(phrase)) return false
  if (!specific && /^(?:请)?(?:帮我|给我)?(?:画|制作|生成|设计|做)(?:一|1)[张幅]/u.test(phrase)
    && !/[?？]|吗|呢|查一下|查看|查询|核实|没出来|到哪一步|失败原因|(?:进度|状态)$/u.test(raw)) return false
  return /进度(?!条)|状态|结果|(?:图|生成|本次|最近的?)记录|原单|失败|没出来|没出图|到哪一步/u.test(phrase)
    || (specific && /怎么样|咋样|卡在哪|到哪了|好没|有没有.{0,6}(?:保存|完成|生成|归档|扣费)/u.test(phrase))
    || /(?:好|完成|做完|生成|出来|成功|保存|归档|扣费)了?(?:吗|么|没)|是否.{0,6}(?:完成|成功|保存|归档)/u.test(phrase)
    || /(?:查一下|查查|查看|查询|核实).{0,16}(?:最新|上一|刚才|最近|生图)/u.test(phrase)
}

/** 查已有图片时，快捷指令和模型意图都不能取得新任务的提交权。 */
export function asksImageStatus(text: string) {
  const phrase = text.normalize('NFKC').trim().replace(/[。!?]+$/u, '')
  return requiresImageEvidence(text) || /(?:查一下|查查|看看|查看).{0,20}(?:进度|状态|记录|原单)/u.test(phrase)
    || /(?:图|任务|生成).{0,16}(?:失败原因|好了吗|完成了吗|出来了吗|没出来|到哪一步|(?:进度|状态)(?:呢|如何|怎么样|$))/u.test(phrase)
    || /\b(?:image|generation) (?:status|progress)\b/iu.test(phrase)
}

/** 整条消息都必须符合语法，禁止从引用、代码、附件、疑问或混合指令中截取生图子串。 */
export function parseImageCommand(text: string) {
  if (typeof text !== 'string' || text.length > 256 || /^(?: {4}|\t)|[\p{Cc}\p{Cf}]/u.test(text)) return
  const raw = text.trim()
  const selected = reference.exec(raw)
  // 指向前一张图的指令需要在本人会话中解析，不能直接降为文生图。
  if (!selected && /这张|那张|上张|再来|再画|重画/u.test(raw)) return
  const instruction = raw.slice(selected?.[0].length ?? 0)
  const phrase = instruction.replace(/ /gu, '').replace(/[。！!]$/u, '')
  if (indirect.test(phrase) || asksImageStatus(phrase) || !sceneText(phrase)) return
  const verb = direct.exec(phrase) ?? (selected ? referenceRequest.exec(phrase) : undefined)
  if (!verb) return
  const action = verb[1]
  if (/^(?:做|来|出|生)$/u.test(action) && !verb[2]) return
  const content = phrase.slice(verb[0].length).replace(/^[：:]/u, '')
  const target = content
    .replace(/^(?:一张)?(?:图片|图像|图|插画)[，,：:]/u, '').replace(/^一个(?=一只)/u, '')
  if (multiple.test(target) || otherTask.test(target) || mixed.test(target) || /[：:]/u.test(target)) return
  const [subject, ...options] = target.split(/[，,、。]/u)
  const kind = output.exec(subject)
  const drawing = action === '画' || action === '绘制' || /图$/u.test(action)
  // 省略“图”时，需要明确的绘画动作或可识别的画面主体，避免把普通文本生成交给付费服务。
  if (!kind && !drawing && !scene.test(subject)) return
  const name = subject.slice(0, kind?.index).replace(subjectUnit, '').replace(/的$/u, '')
  if (!selected && (!name || output.test(name) || /^(?:这|那|它|上面|前一|同样|类似|一|1)$/u.test(name))) return
  if (selected && (!kind || !/[一1]张$/u.test(verb[0]) || !options.every(item => option.test(item)))) return
  if (options.some(item => !item || output.test(item) && !option.test(item))) return
  const intent: ImageIntent = { instruction, referenceAssetIds: selected ? [selected[1]] : [] }
  // 解析主体时跳过的“插画”仍是画风要求。参考图也要保留换背景动作。
  const description = verb[1] ? (/^(?:一张)?插画[，,：:]/u.test(content) ? content : target)
    : phrase.replace(/换(?:个|一个)?背景[，,]?(?:生成|制作|画)[一1]张/u, '更换背景，制作')
  return { intent, description, name }
}

export function parseImageIntent(text: string): ImageIntent | undefined {
  return parseImageCommand(text)?.intent
}

/** 只给明确但缺主体或张数不受支持的生图请求本地提示，普通讨论继续由对话服务处理。 */
export function needsImageDetails(text: string): boolean {
  const phrase = text.trim().replace(/ /gu, '').replace(/[。！!]$/u, '')
  if (!direct.test(phrase) || indirect.test(phrase) || otherTask.test(phrase) || asksImageStatus(phrase)) return false
  return /^[\p{Script=Han}0-9，,、]+$/u.test(phrase) && output.test(phrase.split(/[，,、]/u)[0])
}
