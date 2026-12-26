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

const picture = /图(?!表|书|标|形)|海报|照片|头像|(?:这|那|上|最近|最新|倒数第|第)[一二两12]?张|生成任务/u
const specific = /刚才|刚刚|我的|本次|本轮|会话|这张|那张|上[一张次]|最近|最新|倒数|第[一二12]张/u
export const otherConversation = /(?:前|上|另|其他|别的|之前)(?:一?个|一?次|一?段)?的?(?:会话|聊天|对话)/u
const lookupRequest = /查|看|核实|进度|状态|详情|结果|失败|原单|扣费|记录|归档|好了吗/u
const imageTarget = /(?:最新|上|前|倒数第|最近)[一两二12]?(?:条|张)(?:图|生图|的?详情|的?进度|的?状态|$)/u
const queryStart = /^(?:麻烦|帮我|请|请帮我|我想|我想要|想|只|仅)?(?:查|看|核实|核对)/u
const unnamedRecord = /(?:最新一条|上一条|[两2]条记录)(?:的|现在|[,，]?只列|[,，]?(?:若|有)失败)/u
const queryField = /进度|状态|失败|详情(?!图|页)|结果/u
const unrelated = /物流|快递|发货|订单|消息|项目|工单|审批|退款|付款|报表|图表|商品记录|销售|库存/u
const lesson = /翻译|润色|改写|举例|假设|比如|教程|教我|怎么办|状态有哪些|(?:如何|怎么|怎样).{0,6}(?:查|看|找到)|\bhow (?:to|can i|do i)\b/iu
const feedback = /^(?:这[张幅]|那[张幅])?(?:画面|画质|画风|画布|画法)(?!(?:中|里)?(?:请|帮我|加|改|换|调|去掉|增加|放|删除|移除|变成|调整))/u
const locationOrDelay = /到哪(?:了|一步|儿|里)|在哪|什么时候|啥时候|多长时间|多久|几分钟|还要等|排队(?:吗|中|了|呢)|卡住|太慢了|现在(?:啥|什么)情况/u
const outcome = /没(?:好|出|成功)|失败(?:了|原因|$)|(?:好|完成|做完|生成|出来|成功|保存|归档|扣费|结束)了?(?:吗|么|没)|(?:是否|有没有|能不能).{0,8}(?:保存|存好|完成|生成|归档|扣费|成功|出来)/u
const visualRequest = /^(?:请)?(?:帮我|给我|我想要|我要|来|画|制作|生成|设计|做|出)(?:一|1)[张幅]|(?:展示|体现|表现|呈现|显示).{0,16}(?:状态|进度|结果).{0,8}(?:图|海报)|(?:图[片像]?里|画面|图上).{0,8}(?:改为|改成|换成|设置为)/u

function compact(text: string) {
  return text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'').replace(/[。!?]+$/u,'')
}

/** 短追问只提供查询指代，绝不能作为新图或改图的指令。 */
export function followReference(text:string) {
  const value = compact(text).replace(/^(?:那么|那)(?=它|另|现在|这张|那张)/u,'')
  const suffix = /^(?:的)?(?:现在|目前)?(?:的)?(?:好了吗|好了没|完成了吗|怎么样了?|出来了吗|再查一下|再查一次|为什么失败了?|(?:进度|状态|结果|详情|失败原因)(?:呢|如何|怎么样|是什么)?)$/u
  const other = /^另(?:外)?一张(?:图)?/u
  if (other.test(value)) {
    const rest = value.replace(other,'')
    if (!rest || rest==='呢' || suffix.test(rest)) return 'other'
    return
  }
  const subject = /^(?:它|这张图?|那张图?)/u
  const rest = value.replace(subject,'')
  if (suffix.test(rest) || (rest==='呢' && subject.test(value))) return 'current'
}

/** 在查询候选或提供工具之前判断，与服务端提交检查共用。排除某一张仍可查询另一张。 */
export function lookupPolicy(text: string) {
  const question = compact(text)
  if (/(?:不要|不必|不用|禁止|别|不准|无需|不需要)(?:再|去|帮我|为我|实际|自动){0,3}(?:调用(?:任何)?工具|(?:查看|查询|查|看|读取|访问)(?:我的|本会话的?|当前会话的?|任何|历史|已有|最近的?){0,3}(?:生图|出图|图片|图像|生成|任务)?(?:记录|历史|任务|图片|生图|原单|工具))/u.test(question)) {
    return 'disabled'
  }
  if (lookupRequest.test(question) && (/第(?:[三四五六七八九十]+|[3-9]|[1-9][0-9]+)张/u.test(question) ||
    ((picture.test(question) || imageTarget.test(question)) && otherConversation.test(question)))) return 'outside'
  return 'allowed'
}

/** 只对本人当前图片的事实查询要求回执。教程、翻译和其他业务进度仍可正常对话。 */
export function requiresImageEvidence(text: string, hasImages = false) {
  const raw = text.normalize('NFKC').replace(/\p{Cf}/gu,'').trim()
  const phrase = compact(raw)
  if (lesson.test(raw) || /地图加载|图片上传|图像识别/u.test(phrase)) return false
  if (lookupPolicy(text)==='disabled') return false
  if (hasImages && followReference(text)) return true
  if (queryStart.test(phrase) && queryField.test(phrase) && !unrelated.test(phrase) &&
    (picture.test(phrase) || /前一张/u.test(phrase) || (hasImages && unnamedRecord.test(phrase)))) return true
  if ((picture.test(phrase) || imageTarget.test(phrase)) &&
    /(?:只|仅)(?:查|看|核实)|(?:查|看|核实).{0,16}详情|(?:上一张|最新一张|倒数第[二2]张)的?详情/u.test(phrase)) return true
  if (/\b(?:image|generation) (?:status|progress)\b/iu.test(raw)) return true
  if (hasImages && /^(?:现在|目前|刚才)?(?:进度|状态|结果|好了吗|完成了吗|出来了吗|好了没)(?:呢|如何|怎么样)?$/u.test(phrase)) return true
  const named = specific.test(phrase)
  if (!named && /通常|一般|常见|举个|是什么意思|代表什么|如何处理|怎么处理/u.test(phrase)) return false
  if (!picture.test(phrase) && !/^(?:画|绘制|生成)(?:好|完|成功|失败|的|一[张幅])/u.test(phrase)
    && !(named && /任务/u.test(phrase))) return false
  // “生成一张…成功了没”先按疑问处理。“生成一张展示状态的海报”中的状态是画面内容。
  if (locationOrDelay.test(phrase) || outcome.test(phrase)) return true
  if (/(?:构图|配色|画质|画风).{0,6}(?:怎么样|咋样|如何)/u.test(phrase)) return false
  if (visualRequest.test(phrase) && !/[?？]|吗|呢|查一下|查看|查询|核实|(?:进度|状态)$/u.test(raw)) return false
  return /进度(?!条)|状态|结果|(?:图|生成|本次|最近的?)记录|原单|失败/u.test(phrase)
    || (named && /怎么样|咋样|卡在哪/u.test(phrase))
    || /(?:查一下|查查|查看|查询|核实).{0,16}(?:最新|上一|刚才|最近|生图)/u.test(phrase)
}

/** 同时用于快捷指令、模型意图和服务端提交前检查。否定出图与画面中不要水印等局部约束分开处理。 */
export function blocksImageSubmission(text: string) {
  const phrase = compact(text)
  if (queryStart.test(phrase) && queryField.test(phrase)) return true
  if (followReference(text) || lookupPolicy(text)!=='allowed' || requiresImageEvidence(text) || feedback.test(phrase)) return true
  if (/(?:不要|不必|无[须需]|不用|不准|不可以|不需要|不想|禁止|别|勿|不)(?:再|重新|继续|帮我|给我|立即|直接|新|去|要|用){0,4}(?:画|绘制|生成|生图|出图|重画|改图|做图|作图|图片|图像|海报|设计|制作|做海报|做头像)/u.test(phrase)
    || /只(?:要|能|输出|用|回复|给我|出)(?:文字|文本|文案)/u.test(phrase)) return true
  if (/\b(?:(?:do not|don['’]t|never)\s+(?:\w+\s+){0,3}(?:draw|create|generate|render|edit)|no (?:images?|pictures?))\b/iu.test(text)) return true
  return /[?？]|(?:查一下|查查|看看|查看).{0,20}(?:进度|状态|记录|原单)|(?:图|任务|生成).{0,16}(?:失败原因|没出来|到哪一步|(?:进度|状态)(?:呢|如何|怎么样|$))/u.test(text)
    || /(?:生图|出图|生成|图片|画|绘制)/u.test(phrase) && (locationOrDelay.test(phrase) || outcome.test(phrase))
    || /^(?:请|帮我|给我)?(?:已|刚|已经)?(?:生成|画|做|绘制|生图|出图)(?:过|了|的)|(?:生成|生图|出图|画)(?:好|完)了没/u.test(phrase)
    || /(?:生图|出图|生成|图片|画).{0,16}(?:要多久|多长时间|几分钟|要等|多少钱|在哪|到哪|排队中|卡住|太慢了)/u.test(phrase)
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
  if (indirect.test(phrase) || blocksImageSubmission(phrase) || !sceneText(phrase)) return
  if (/^画[面质风布法]/u.test(phrase)) return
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
  if (!direct.test(phrase) || indirect.test(phrase) || otherTask.test(phrase) || blocksImageSubmission(phrase)) return false
  return /^[\p{Script=Han}0-9，,、]+$/u.test(phrase) && output.test(phrase.split(/[，,、]/u)[0])
}
