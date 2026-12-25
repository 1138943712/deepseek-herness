import { Reason } from '../../packages/contracts/enums.ts'
import { parseImageIntent } from '../../packages/contracts/image-intent.ts'
import { portalUrl } from '../../packages/contracts/session.ts'
import { imagePath, ImageInputType, ImageMode, isImageInput, isImageTask, taskIdPattern,
  type ImageInput } from '../../packages/contracts/image.ts'
import { fields, record } from '../../packages/contracts/memory.ts'
import { gateway, type Reply } from './gateway.ts'

export const imageToolName = 'enterprise_generate_image'
export interface Session { id: string; header: { origin?: string } }
interface Agent { id: string; status: string; session: Session }
interface Exec { agent?: Agent; signal: AbortSignal }
export interface ImageContext {
  agents: { get(id: string): Agent | undefined; currentInitiator(): Agent | undefined }
  tools: { register(tool: ReturnType<typeof imageTool>): void }
}
export interface ImageTurn {
  input: ImageInput
  ready: Promise<boolean>
  receipt?: Promise<string>
}

/** 消息身份与正文已经由 ownerMessage 验证，附件不可隐式外发或静默丢弃。 */
export function imageTurn(session: Session, message: unknown, owner: { eventId: string; text: string },
  ready: Promise<boolean>): ImageTurn | undefined {
  if (session.header.origin === 'subagent' || !record(message) || !Array.isArray(message.content)
    || message.content.length !== 1 || message.content[0]?.type !== 'text') return
  const intent = parseImageIntent(owner.text)
  if (!intent) return
  const input: ImageInput = {
    sessionId: session.id, sourceMessageId: owner.eventId, outputIndex: 1,
    inputTypeCode: intent.referenceAssetIds.length ? ImageInputType.Reference : ImageInputType.Text,
    ...intent,
  }
  if (isImageInput(input)) return { input, ready }
}

// 向模型仅返回本机任务编号和展示用数字码。原话、素材、记忆、服务商回执均留在后台。
function receipt(reply: Reply, input: ImageInput, lookup: boolean) {
  const envelope: unknown = JSON.parse(reply.body)
  if (!fields(envelope, ['code', 'data', 'message']) || typeof envelope.message !== 'string'
    || !envelope.message.trim()) return
  const { code, data } = envelope
  if (code === 200 && (reply.status === 200 || !lookup && reply.status === 202)
    && isImageTask(data) && data.inputTypeCode === input.inputTypeCode) {
    return JSON.stringify({ taskId: data.taskId, inputTypeCode: data.inputTypeCode, executionModeCode: data.executionModeCode })
  }
  if (!lookup && typeof code === 'number' && Object.hasOwn(rejections, code)
    && Math.floor(code / 100) === reply.status && data === null) return JSON.stringify({ code })
}

const rejections: Record<number, string> = {
  [Reason.InvalidField]: '生图要求不符合格式，请核对本轮输入。',
  [Reason.InvalidAsset]: '参考图格式或尺寸不符合要求。',
  [Reason.UnsupportedImageOptions]: '模型不支持本次生图参数。',
  [Reason.Unauthenticated]: '当前登录已过期，请重新登录。',
  [Reason.Forbidden]: '当前账号没有生图或素材外发权限。',
  [Reason.NotFound]: '找不到该内容，请从本人的文件中选择参考图。',
  [Reason.Conflict]: '原消息已有不同参数的任务，请查看原任务。',
  [Reason.OverLimit]: '未提交，额度不足。',
  [Reason.LimitUnavailable]: '未提交，暂时无法核算额度。',
}

/** POST 无法确认时，最多按原消息只读查一次。工具的同轮重复调用复用这一次的结果。 */
async function submit(input: ImageInput, signal: AbortSignal, send: typeof gateway): Promise<string> {
  let requestId: string | undefined
  try {
    const reply = await send(imagePath, input, signal)
    if (reply.requestId && taskIdPattern.test(reply.requestId)) requestId = reply.requestId
    const result = receipt(reply, input, false)
    if (result) return result
  } catch { /* 收到错误或连接中断均按可能受理处理，仅查原单。 */ }
  if (!signal.aborted) {
    const { sessionId, sourceMessageId, outputIndex } = input
    const key = new URLSearchParams({ sessionId, sourceMessageId, outputIndex: String(outputIndex) })
    try {
      const found = receipt(await send(imagePath + '/lookup?' + key, undefined, signal), input, true)
      if (found) return found
    } catch { /* 不传播套接字错误，保留原请求编号用于人工核对。 */ }
  }
  return JSON.stringify({ unconfirmed: true, requestId })
}

export function imageTool(agents: ImageContext['agents'], current: (session: Session) => ImageTurn | undefined,
  send: typeof gateway = gateway) {
  return {
    name: imageToolName,
    description: '只按本轮员工本人已明确的商品图要求登记一张图片。禁止模型指定素材、员工、数量或提示词。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render(_: unknown, value: unknown) {
        if (typeof value !== 'string') throw Error('生图回执格式错误')
        return [{ type: 'text', text: value }]
      },
    },
    async execute(args: unknown, { agent, signal }: Exec) {
      signal.throwIfAborted()
      if (!fields(args, []) || !agent) throw Error('生图工具只接受本轮本人指令')
      const valid = () => agent.status === 'running' && agent.session.header.origin !== 'subagent'
        && agents.get(agent.id) === agent && agents.currentInitiator() === agent
      const turn = valid() && current(agent.session)
      if (!turn) throw Error('本轮没有可核验的生图指令')
      const ready = await turn.ready
      signal.throwIfAborted()
      if (!ready || !valid() || current(agent.session) !== turn) throw Error('本人原消息未确认，已停止登记')
      return turn.receipt ??= submit(turn.input, signal, send)
    },
    presentCall: () => ({ card: 'generic', title: '登记生图任务' }),
    presentResult: () => ({ card: 'generic', title: '生图任务回执' }),
  }
}

/** 模拟对话只展示已校验的工具结果，不向浏览器传递服务商地址或模型返回的任意链接。 */
export function imageReply(content: string, slot = process.env.PILOT_SLOT) {
  const pending = '还未确认任务状态，请打开顶部「生图」核对原单，勿重复生成。'
  let value: unknown
  try { value = JSON.parse(content) } catch { return pending }
  if (!record(value)) return pending
  if (typeof value.code === 'number' && Object.hasOwn(rejections, value.code)) return rejections[value.code]
  if (value.unconfirmed === true && typeof value.requestId === 'string' && taskIdPattern.test(value.requestId))
    return pending + '请求编号 ' + value.requestId
  const { taskId, inputTypeCode, executionModeCode } = value
  const kind = inputTypeCode === ImageInputType.Reference ? '参考图生图' : inputTypeCode === ImageInputType.Text ? '文生图' : ''
  const mode = executionModeCode === ImageMode.Live ? '真实' : executionModeCode === ImageMode.Mock ? '模拟' : ''
  if (!kind || !mode || typeof taskId !== 'string' || !taskIdPattern.test(taskId)) return pending
  const link = slot === 'a' || slot === 'b' ? portalUrl + '#image-' + taskId : ''
  return mode + kind + '任务已登记。' + (link ? '[查看进度和成品](' + link + ')' :
    '请打开顶部「生图」查看。') + '\n\n任务编号 ' + taskId
}
