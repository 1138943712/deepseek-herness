import { fields,positive } from './memory.ts'

export const interruptedChat = '无法核实本轮对话结果，系统不会自动重发。'

/** 10/20 为已完成的生图列表/详情，30/40 为个人偏好列表/详情。50 的阶段 10/20/30 表示开始、完成、停止。 */
export const ChatStep = { List: 10, Detail: 20, MemoryList: 30, MemoryDetail: 40, Task:50 } as const
export const taskLabels = {
  10:'规划步骤',20:'核对任务上下文',30:'计算数值',40:'汇总数据',50:'对比数据',60:'查找重复',
  70:'筛选和排序',80:'校验结果',90:'生成表格',100:'调整计划',110:'修正结果',120:'重试只读查询',130:'整理答复',
  // 协作仅传操作码。实时展示与断线回放共用固定分工，不展示子任务原文或模型推理。
  140:'【协作调度】分派只读任务',150:'【数据分析】计算、汇总或排序',160:'【清单核查】查重或比较差异',
  170:'【报表整理】生成清单表格',180:'【独立复核】核对各项结果',
  190:'【方案起草】拟定实施步骤',200:'【风险评估】查找风险和限制',210:'【综合答复】整合方案与风险建议',
  220:'【任务研判】判断协作需要并起草答复',230:'本地核算完成，未请求模型',240:'本地执行只读计算',
  250:'固定本轮任务约束',260:'【答案校验】逐项核对原始要求',
  270:'原稿符合本轮约束',280:'已按约束修正答复',290:'约束待确认，已隐藏草稿',
  // 仅传原消息中的分工序号。工作区与断点回放共享同一份文案，不公开任务标题、草稿或私有标识。
  310:'【方案起草】分工 1',320:'【方案起草】分工 2',330:'【方案起草】分工 3',
  340:'【方案起草】分工 4',350:'【方案起草】分工 5',360:'【综合答复】按原序整合各项草稿',
  380:'已从本地恢复方案，未请求模型',
  390:'模型服务确认失败，已保存进度，将仅重试失败项',
  400:'已请求暂停，当前批次结束后不启动下一步',
  410:'已请求继续，将核对原任务',
  420:'已补充要求，将核对原任务后继续',
  450:'【只读工具】选择已授权的数据源',
  460:'【工具核对】整理已验证的字段',
  470:'请在任务中心补充活动人数',
  480:'请在任务中心补充活动总预算',
  490:'请在任务中心补充活动人数和总预算',
  500:'文字额度不足，本批没有发送，已保留断点',
} as const
export type TaskOperation=keyof typeof taskLabels
// 规划消息只允许本轮的有界序号、依赖和预定义分类。模型返回的标题与任务内容不会出现在公开进度中。
export const planTitles={
  10:'方案设计',20:'场地与资源',30:'流程安排',40:'时间安排',50:'经费核算',
  60:'风险应对',70:'文案撰写',80:'验收与复盘',
} as const
export interface PlanEvent {
  kindCode:50
  operationCode:370
  phaseCode:20
  groupNo:number
  titleCode:keyof typeof planTitles
  after:number[]
}
export type ChatProgress =
  | PlanEvent
  | { kindCode:50; operationCode:TaskOperation; phaseCode:10|20|30 }
  | { kindCode: typeof ChatStep.List; count: number }
  | { kindCode: typeof ChatStep.Detail; index: 1 | 2; found: boolean }
  | { kindCode: typeof ChatStep.MemoryList; count: number }
  | { kindCode: typeof ChatStep.MemoryDetail; index: number; found: boolean }
export interface ChatReply { reply: string; local: boolean }

export function isChatProgress(event: unknown): event is ChatProgress {
  if(fields(event,['kindCode','operationCode','phaseCode','groupNo','titleCode','after'])) {
    const {kindCode,operationCode,phaseCode,groupNo,titleCode,after}=event
    if(kindCode!==50 || operationCode!==370 || phaseCode!==20 || !positive(groupNo) || groupNo>5 ||
      !positive(titleCode) || !Object.hasOwn(planTitles,titleCode) ||
      !Array.isArray(after) || after.length>4 || new Set(after).size!==after.length) return false
    for(const id of after) if(!positive(id) || id>5 || id===groupNo) return false
    return true
  }
  if(fields(event,['kindCode','operationCode','phaseCode'])) return event.kindCode===ChatStep.Task &&
    typeof event.operationCode==='number' && Object.hasOwn(taskLabels,event.operationCode) &&
    (event.phaseCode===20 || ![390,400,410,420,470,480,490,500].includes(event.operationCode) && (event.phaseCode===10 || event.phaseCode===30))
  if (fields(event,['kindCode','count'])) {
    if (event.kindCode === ChatStep.List) return event.count === 0 || event.count === 1 || event.count === 2
    return event.kindCode === ChatStep.MemoryList && typeof event.count === 'number'
      && Number.isInteger(event.count) && event.count >= 0 && event.count <= 6
  }
  if (!fields(event,['kindCode','index','found']) || typeof event.found !== 'boolean') return false
  if (event.kindCode === ChatStep.Detail) return event.index === 1 || event.index === 2
  return event.kindCode === ChatStep.MemoryDetail && typeof event.index === 'number'
    && Number.isInteger(event.index) && event.index >= 1 && event.index <= 6
}

/** 仅呈现固定操作、本轮序号和数量，消息记录中不展示工具内部编号与偏好原文。 */
export function progressText(event: ChatProgress): string {
  if(event.kindCode===ChatStep.Task && event.operationCode===370)
    return '【协作调度】分工 '+event.groupNo+' · '+planTitles[event.titleCode]+' · '+
      (event.after.length?'依赖分工 '+event.after.join('、'):'可独立执行')
  if(event.kindCode===ChatStep.Task && [390,400,410,420,470,480,490,500].includes(event.operationCode)) return taskLabels[event.operationCode]
  if(event.kindCode===ChatStep.Task) return taskLabels[event.operationCode]+' · '+
    (event.phaseCode===10?'进行中':event.phaseCode===20?'已完成':'已停止')
  if (event.kindCode === ChatStep.List) return '查询生图记录 · 找到 ' + event.count + ' 条'
  if (event.kindCode === ChatStep.MemoryList) return '查询个人偏好 · 找到 ' + event.count + ' 条'
  const target = event.kindCode === ChatStep.MemoryDetail ? '第 ' + event.index + ' 条偏好'
    : event.index === 1 ? '最新一条' : '上一条'
  return '核对' + target + '详情 · ' + (event.found ? '已查到' : '暂时无法核实')
}

/** /api/v1/chat 的 JSON 答复和 SSE 的每个 data 帧共用同一结构。 */
export function chatData(value: unknown): ChatProgress | ChatReply {
  if (fields(value,['code','data','message']) && value.code === 200
    && typeof value.message === 'string' && value.message.trim()) {
    const {data} = value
    if (isChatProgress(data)) return data
    if (fields(data,['reply','local']) && typeof data.reply === 'string' && typeof data.local === 'boolean') {
      return {reply:data.reply,local:data.local}
    }
  }
  throw Error('无法核实本轮对话结果')
}
