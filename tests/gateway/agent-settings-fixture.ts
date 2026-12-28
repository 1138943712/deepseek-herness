import type { AgentDay } from '../../packages/contracts/agent-settings.ts'

/** 仅限合成数据。第一日同时含成功、异常、待核实和已知零用量，其他日无任务。 */
export const sampleOverview:AgentDay[]=Array.from({length:7},(_,i)=>({
  day:'2026-12-'+(28-i),tasks:i?0:4,delivered:i?0:3,pending:0,unconfirmed:i?0:1,resumed:i?0:2,
  recovered:i?0:1,avgMs:i?null:1450,steps:i?0:6,completed:i?0:5,pendingSteps:i?0:1,
  inputTokens:i?null:340,outputTokens:i?null:0,unknownTokens:i?0:1,
  events:i?[]:[{kind:70,tool:null,count:1,avgMs:null},{kind:10,tool:50,count:4,avgMs:19},
    {kind:160,tool:null,count:5,avgMs:240},{kind:30,tool:null,count:2,avgMs:null}],
}))

/** 三组匿名计量。区分空闲、高峰、未定价旧账和确认零实扣。 */
export const sampleCosts={
  currency:'CNY',windowHours:24,groups:[
    {modelId:'deepseek-flash',templateVersion:30,priceVersion:10,calls:2,completed:1,failed:1,pending:0,
      inputTokens:100,outputTokens:25,cacheHitTokens:80,cacheMissTokens:20,usageCount:2,cacheCount:2,
      estimateCount:2,estimatedCost:'0.0001216000',failedEstimateCount:1,failedEstimatedCost:'0.0000050000',
      billedCount:1,cost:'0.0000000000'},
    {modelId:'deepseek-flash',templateVersion:26,priceVersion:20,calls:1,completed:1,failed:0,pending:0,
      inputTokens:2,outputTokens:0,cacheHitTokens:2,cacheMissTokens:0,usageCount:1,cacheCount:1,
      estimateCount:1,estimatedCost:'0.0000000800',failedEstimateCount:0,failedEstimatedCost:null,
      billedCount:1,cost:'0.0000000001'},
    {modelId:'deepseek-flash',templateVersion:19,priceVersion:null,calls:2,completed:0,failed:1,pending:1,
      inputTokens:null,outputTokens:null,cacheHitTokens:null,cacheMissTokens:null,usageCount:0,cacheCount:0,
      estimateCount:0,estimatedCost:null,failedEstimateCount:0,failedEstimatedCost:null,billedCount:0,cost:null},
  ],
} as const

/** 已交付轮次含异常调用，未交付轮次也可能每次调用都成功。待交付和未知各自计量。 */
export const sampleDeliveries={
  currency:'CNY',windowHours:24,groups:[
    {outcomeCode:10,reasonCode:null,runs:2,calls:3,failedCalls:1,estimateCount:3,estimatedCost:'0.3000000000',
      unestimatedRuns:0,billedCount:3,cost:'0.2000000000',unbilledRuns:0},
    {outcomeCode:20,reasonCode:30,runs:2,calls:5,failedCalls:0,estimateCount:4,estimatedCost:'0.1000000000',
      unestimatedRuns:1,billedCount:2,cost:'0.0000000000',unbilledRuns:2},
    {outcomeCode:20,reasonCode:120,runs:1,calls:2,failedCalls:1,estimateCount:2,estimatedCost:'0.0000000001',
      unestimatedRuns:0,billedCount:0,cost:null,unbilledRuns:1},
    {outcomeCode:30,reasonCode:null,runs:1,calls:0,failedCalls:0,estimateCount:0,estimatedCost:null,
      unestimatedRuns:0,billedCount:0,cost:null,unbilledRuns:0},
    {outcomeCode:40,reasonCode:null,runs:1,calls:1,failedCalls:0,estimateCount:1,estimatedCost:'0.4000000000',
      unestimatedRuns:0,billedCount:0,cost:null,unbilledRuns:1},
  ],
} as const
