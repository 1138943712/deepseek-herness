/** 个人工作区不接收管理配置。独立 admin 请求和响应共用可执行契约。 */
export const agentSettingsPath = '/api/v1/agent-settings'
export interface AgentSettings {
  /** 首次中断后允许自动继续的整小时数，从 1 至 168。 */
  recoveryHours: number
  /** 服务端签发的配置版本，修改时必须提交原值。 */
  configVersion: number
}

/** 同时由网关和独立管理页调用，浏览器内不依赖模块全局变量。 */
export function isAgentSettings(input: unknown): input is AgentSettings {
  return !!input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 2 &&
    'recoveryHours' in input && typeof input.recoveryHours === 'number' && Number.isInteger(input.recoveryHours) &&
    input.recoveryHours >= 1 && input.recoveryHours <= 168 &&
    'configVersion' in input && typeof input.configVersion === 'number' && Number.isInteger(input.configVersion) &&
    input.configVersion > 0 && input.configVersion <= 2147483647
}

export const agentPolicyPath = agentSettingsPath + '/policy'
export const agentOverviewPath = agentSettingsPath + '/overview'

export const agentToolCodes = {
  list_personal_preferences:10, get_preference:20, list_recent_images:30, get_image_status:40,
  calculate:50, aggregate_data:60, compare_data:70, find_duplicates:80,
  sort_filter:90, get_task_context:100, validate_result:110, generate_table:120,
} as const
export const agentStepCodes = {
  tool:10, correction:20, replan:30, retry:40, invalid_arguments:50, forbidden:60,
  timeout:70, unconfirmed:80, unavailable:90, invalid_output:100, loop:110, budget:120,
  missing_context:130, cancelled:140, stale:150, model:160,
  malformed_call:170, nonempty_args:180, duplicate_call:190, multiple_calls:200,
  wrong_tool:210, bad_assignment:220, bad_reply:230, auto_team:240, local_result:250,
  constraints_saved:260, quality_pass:270, quality_repair:280, quality_clarify:290,
} as const
export type AgentStepKind = keyof typeof agentStepCodes
/** 答案校验以澄清结束时，记录一个主因，不存原文。 */
export const deliveryReasonCodes = {
  clarify:10,budget:20,schedule:30,length:40,name:50,other:60,structure:70,
} as const
export const agentToolLabels:Record<number,string> = {
  10:'列出个人偏好',20:'查看偏好详情',30:'列出最近图片',40:'查看图片状态',50:'数值计算',60:'数据汇总',
  70:'数据对比',80:'查找重复',90:'排序筛选',100:'读取任务上下文',110:'核验结果',120:'生成表格',
}
export const agentStepLabels:Record<number,string> = {
  10:'工具完成',20:'纠错',30:'重新规划',40:'只读重试',50:'参数异常',60:'权限拒绝',70:'超时',
  80:'待核实',90:'服务不可用',100:'输出异常',110:'重复调用',120:'预算耗尽',130:'缺少上下文',
  140:'已取消',150:'版本失效',160:'模型完成',
  170:'工具回执结构异常',180:'非空参数',190:'重复调用',200:'多项调用',210:'工具不匹配',
  220:'分派不完整',230:'结构化答复异常',240:'自主协作',250:'本地完成',
  260:'已保存任务约束',270:'答案校验通过',280:'答案校验修正',290:'答案需要澄清',
}
export const agentPolicyRegistry = {
  step:{field:'app.agent_step_event.kind_code',codes:agentStepCodes,labels:agentStepLabels,
    defaultValue:undefined,nullMeaning:undefined,introducedIn:15,deprecatedIn:null,
    addedIn17:['malformed_call','nonempty_args','duplicate_call','multiple_calls','wrong_tool',
      'bad_assignment','bad_reply','auto_team','local_result'] as const satisfies readonly AgentStepKind[],
    addedIn18:['constraints_saved','quality_pass','quality_repair','quality_clarify'] as const satisfies readonly AgentStepKind[]},
  tool:{field:'app.agent_step_event.tool_code',codes:agentToolCodes,labels:agentToolLabels,
    defaultValue:null,nullMeaning:'无关联工具',introducedIn:15,deprecatedIn:null},
  disabled:{field:'app.agent_policy.disabled_tools',codes:agentToolCodes,labels:agentToolLabels,
    defaultValue:[],nullMeaning:undefined,introducedIn:15,deprecatedIn:null},
} as const

/** 接口固定外部模型 deepseek-flash。工具开关只能收紧当前员工已有的权限。 */
export interface AgentPolicy extends AgentSettings {
  maxSteps:number
  budgetMs:number
  requestTimeoutMs:number
  maxTokens:number
  maxCorrections:number
  maxReplans:number
  readRetries:number
  memoryEnabled:boolean
  tools:Record<string,boolean>
}
export const defaultAgentPolicy:AgentPolicy = {
  recoveryHours:24,configVersion:1,maxSteps:8,budgetMs:90_000,requestTimeoutMs:45_000,maxTokens:4096,
  maxCorrections:1,maxReplans:2,readRetries:2,memoryEnabled:true,
  tools:Object.fromEntries(Object.keys(agentToolCodes).map(name=>[name,true])),
}

/** 网关、断点和管理页共用，严格拒绝未知工具、字段以及浮点数。 */
export function isAgentPolicy(value:unknown, codes=agentToolCodes):value is AgentPolicy {
  function record(item:unknown):item is Record<string,unknown> {
    return !!item && typeof item==='object' && !Array.isArray(item)
  }
  function integer(item:unknown,low:number,high:number):item is number {
    return typeof item==='number' && Number.isInteger(item) && item>=low && item<=high
  }
  if (!record(value) || Object.keys(value).length!==11 || !record(value.tools)) return false
  const tools=value.tools
  return integer(value.recoveryHours,1,168) && integer(value.configVersion,1,2147483647) &&
    integer(value.maxSteps,1,32) && integer(value.budgetMs,5_000,180_000) &&
    integer(value.requestTimeoutMs,1_000,90_000) && value.requestTimeoutMs<=value.budgetMs &&
    integer(value.maxTokens,256,8192) && integer(value.maxCorrections,0,1) &&
    integer(value.maxReplans,0,2) && integer(value.readRetries,0,2) && typeof value.memoryEnabled==='boolean' &&
    Object.keys(tools).length===Object.keys(codes).length &&
    Object.keys(codes).every(name=>Object.hasOwn(tools,name) && typeof tools[name]==='boolean')
}

/** 只返回固定七个上海自然日的分组统计。未知 token、平均耗时保持 null。 */
export interface AgentDay {
  day:string
  tasks:number
  delivered:number
  pending:number
  unconfirmed:number
  resumed:number
  recovered:number
  avgMs:number|null
  steps:number
  completed:number
  pendingSteps:number
  inputTokens:number|null
  outputTokens:number|null
  unknownTokens:number
  events:{kind:number;tool:number|null;count:number;avgMs:number|null}[]
}

export function isAgentOverview(data:unknown):data is AgentDay[] {
  function record(value:unknown,n:number):value is Record<string,unknown> {
    return !!value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===n
  }
  function count(value:unknown):value is number {
    return typeof value==='number' && Number.isSafeInteger(value) && value>=0
  }
  function optional(value:unknown) {return value===null || count(value)}
  if (!Array.isArray(data) || data.length!==7) return false
  let prev=Infinity
  for (const row of data) {
    if (!record(row,15) || typeof row.day!=='string' || !/^\d{4}-\d{2}-\d{2}$/u.test(row.day) ||
        !count(row.tasks) || !count(row.pending) || !count(row.delivered) || !count(row.unconfirmed) ||
        !count(row.resumed) || !count(row.recovered) || !optional(row.avgMs) ||
        !count(row.steps) || !count(row.completed) || !count(row.pendingSteps) ||
        !optional(row.inputTokens) || !optional(row.outputTokens) || !count(row.unknownTokens) ||
        row.delivered+row.pending+row.unconfirmed>row.tasks || row.resumed>row.tasks ||
        row.recovered>Math.min(row.resumed,row.delivered) || row.completed+row.pendingSteps>row.steps ||
        row.unknownTokens>row.steps || !Array.isArray(row.events) || row.events.length>29*13) return false
    const date=Date.parse(row.day)
    if (!Number.isFinite(date) || (prev!==Infinity && prev-date!==86400000)) return false
    prev=date
    for (const event of row.events) {
      if (!record(event,4) || !count(event.kind) || !optional(event.tool) || !count(event.count) ||
          !event.count || !optional(event.avgMs)) return false
    }
  }
  return true
}

/** 回环管理员凭独立会话和 CSRF 只读，固定近 24 小时全部工作区匿名分组，无查询参数。 */
export const agentCostsPath=agentSettingsPath+'/costs'
export const agentRoleLabels:Record<number,string>={
  8:'生图提示优化',19:'普通对话',20:'任务规划',21:'任务调度',22:'数据分析',23:'清单核查',24:'报表整理',
  25:'独立复核',26:'方案起草',27:'风险评估',28:'综合答复',29:'任务研判',30:'答案校验',31:'批量生图意图',32:'批量生图决策',33:'以图生图决策',34:'动态规划',35:'只读工具选择',36:'工具结果核对',101:'视觉理解',103:'图片质检',
  104:'参考图一致性',105:'逐商品一致性核对',
}
export const agentPriceLabels:Record<number,string>={10:'空闲',20:'高峰'}

export interface AgentCostGroup {
  modelId:'deepseek-flash'
  templateVersion:number
  priceVersion:number|null
  calls:number
  completed:number
  failed:number
  pending:number
  inputTokens:number|null
  outputTokens:number|null
  cacheHitTokens:number|null
  cacheMissTokens:number|null
  usageCount:number
  cacheCount:number
  estimateCount:number
  estimatedCost:string|null
  failedEstimateCount:number
  failedEstimatedCost:string|null
  billedCount:number
  cost:string|null
}
export interface AgentCosts {
  currency:'CNY'
  windowHours:24
  groups:readonly AgentCostGroup[]
}

/** 网关和浏览器共用。仅接收匿名汇总字段；金额是元的十进制字符串，未知必须为 null。 */
export function isAgentCosts(value:unknown):value is AgentCosts {
  function record(row:unknown,n:number):row is Record<string,unknown> {
    return !!row && typeof row==='object' && !Array.isArray(row) && Object.keys(row).length===n
  }
  function count(n:unknown):n is number {return typeof n==='number' && Number.isSafeInteger(n) && n>=0}
  function money(s:unknown,n:number) {
    return n===0 ? s===null : typeof s==='string' && /^(?:0|[1-9]\d{0,25})(?:\.\d{1,10})?$/u.test(s)
  }
  function units(s:string) {
    const [whole,fraction='']=s.split('.')
    return BigInt(whole+fraction.padEnd(10,'0'))
  }
  if (!record(value,3) || value.currency!=='CNY' || value.windowHours!==24 ||
      !Array.isArray(value.groups) || value.groups.length>512) return false
  const keys=new Set<string>()
  for(const r of value.groups) {
    if(!record(r,19) || r.modelId!=='deepseek-flash' ||
      !count(r.templateVersion) || !r.templateVersion || r.templateVersion>2147483647 ||
      r.priceVersion!==null && (!count(r.priceVersion) || !r.priceVersion || r.priceVersion>32767) ||
      !count(r.calls) || !r.calls || !count(r.completed) || !count(r.failed) || !count(r.pending) ||
      r.completed+r.failed+r.pending!==r.calls ||
      !count(r.usageCount) || !count(r.cacheCount) || !count(r.estimateCount) ||
      !count(r.failedEstimateCount) || !count(r.billedCount)) return false
    const group=[r.modelId,r.templateVersion,r.priceVersion].join('/')
    if(keys.has(group)) return false
    keys.add(group)
    const closed=r.completed+r.failed
    if(r.usageCount>closed || r.cacheCount>closed || r.billedCount>closed ||
      r.estimateCount>Math.min(r.cacheCount,r.usageCount) || r.estimateCount!==(r.priceVersion===null?0:r.calls) ||
      r.failedEstimateCount!==(r.priceVersion===null?0:r.failed) ||
      !money(r.estimatedCost,r.estimateCount) || !money(r.failedEstimatedCost,r.failedEstimateCount) ||
      !money(r.cost,r.billedCount) || typeof r.failedEstimatedCost==='string' &&
        typeof r.estimatedCost==='string' && units(r.failedEstimatedCost)>units(r.estimatedCost)) return false
    // 未定价的旧记录可能只返回了输入或输出，不能用零补齐另一项。
    if(r.inputTokens!==null && !count(r.inputTokens) || r.outputTokens!==null && !count(r.outputTokens) ||
      !closed && (r.inputTokens!==null || r.outputTokens!==null) ||
      r.usageCount>0 && (r.inputTokens===null || r.outputTokens===null)) return false
    if(r.cacheCount===0) {
      if(r.cacheHitTokens!==null || r.cacheMissTokens!==null) return false
    } else {
      if(!count(r.cacheHitTokens) || !count(r.cacheMissTokens) || r.inputTokens===null) return false
      const known=r.cacheHitTokens+r.cacheMissTokens
      if(known>r.inputTokens || r.cacheCount===closed && known!==r.inputTokens) return false
    }
  }
  return true
}

/** 仅回环管理员会话及 CSRF 可 GET，无参数、无副作用，可重试。按文字协作每轮首次登记统计近 24 小时。 */
export const agentDeliveriesPath=agentSettingsPath+'/deliveries'
export const deliveryOutcomeCodes={delivered:10,undelivered:20,pending:30,unknown:40} as const
export const deliveryOutcomeLabels:Record<number,string>={
  10:'成稿交付',20:'未交付',30:'处理中或待交付',40:'结果未知',
}
/** 10 至 70 为校验澄清主因。其余仅在只读统计中按整轮结果归类，不写回步骤。 */
export const deliveryReasonLabels:Record<number,string>={
  10:'模型请求澄清',20:'预算不符',30:'排班不符',40:'篇幅不符',50:'名称不符',60:'格式或其他约束',
  70:'结构化结果不完整',80:'取消',90:'过期',100:'版本失效',110:'模型输出异常',120:'超时',
  130:'服务不可用',140:'预算耗尽',150:'其他失败或待核实',160:'旧版澄清或拦截',
}
export interface AgentDeliveryGroup {
  outcomeCode:number
  /** 仅未交付有一个主因。其余为 null。 */
  reasonCode:number|null
  runs:number
  calls:number
  failedCalls:number
  /** 估价与实扣按调用分别累计，金额为人民币元。无已知调用金额时返回 null。 */
  estimateCount:number
  estimatedCost:string|null
  billedCount:number
  cost:string|null
  /** 至少有一笔调用缺估价或实扣的轮数。无模型调用的轮次不算缺账。 */
  unestimatedRuns:number
  unbilledRuns:number
}
export interface AgentDeliveries {
  currency:'CNY'
  windowHours:24
  groups:readonly AgentDeliveryGroup[]
}

/** 网关响应前与管理页展示前共用。未知读码保留原值，不能将结果未知的轮次计为未交付。 */
export function isAgentDeliveries(value:unknown,outcomes:typeof deliveryOutcomeCodes=deliveryOutcomeCodes):value is AgentDeliveries {
  function record(row:unknown,n:number):row is Record<string,unknown> {
    return !!row && typeof row==='object' && !Array.isArray(row) && Object.keys(row).length===n
  }
  function count(n:unknown):n is number {return typeof n==='number' && Number.isSafeInteger(n) && n>=0}
  function code(n:unknown):n is number {return count(n) && n>0 && n<=32767}
  function amount(runs:number,calls:number,known:unknown,money:unknown,incomplete:unknown) {
    if (!count(known) || known>calls || !count(incomplete) || incomplete>Math.min(runs,calls-known) ||
        (incomplete===0)!==(known===calls)) return false
    return known===0 ? money===null : typeof money==='string' && /^(?:0|[1-9]\d{0,25})(?:\.\d{1,10})?$/u.test(money)
  }
  if (!record(value,3) || value.currency!=='CNY' || value.windowHours!==24 ||
      !Array.isArray(value.groups) || value.groups.length>512) return false
  const seen=new Set<string>()
  for(const r of value.groups) {
    if (!record(r,11) || !code(r.outcomeCode) || r.reasonCode!==null && !code(r.reasonCode) ||
        !count(r.runs) || !r.runs || !count(r.calls) || !count(r.failedCalls) || r.failedCalls>r.calls ||
        !amount(r.runs,r.calls,r.estimateCount,r.estimatedCost,r.unestimatedRuns) ||
        !amount(r.runs,r.calls,r.billedCount,r.cost,r.unbilledRuns)) return false
    if (r.outcomeCode===outcomes.undelivered && r.reasonCode===null ||
        (r.outcomeCode===outcomes.delivered || r.outcomeCode===outcomes.pending || r.outcomeCode===outcomes.unknown) &&
        r.reasonCode!==null) return false
    const key=r.outcomeCode+'/'+r.reasonCode
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}
