import type { AgentDay } from '../../packages/contracts/agent-settings.ts'

/** 仅限合成数据。第一日同时含成功、异常、待核实和已知零用量，其他日无任务。 */
export const sampleOverview:AgentDay[]=Array.from({length:7},(_,i)=>({
  day:'2026-12-'+(28-i),tasks:i?0:4,delivered:i?0:3,pending:0,unconfirmed:i?0:1,resumed:i?0:2,
  recovered:i?0:1,avgMs:i?null:1450,steps:i?0:6,completed:i?0:5,pendingSteps:i?0:1,
  inputTokens:i?null:340,outputTokens:i?null:0,unknownTokens:i?0:1,
  events:i?[]:[{kind:70,tool:null,count:1,avgMs:null},{kind:10,tool:50,count:4,avgMs:19},
    {kind:160,tool:null,count:5,avgMs:240},{kind:30,tool:null,count:2,avgMs:null}],
}))
