import { lookupPolicy, parseImageIntent } from '../../packages/contracts/image-intent.ts'
import { analyze, memoryDirectives } from '../../packages/contracts/memory-rules.ts'
import { intentRoute } from './intent-route.ts'
import { unparsedTeamList } from './task-context.ts'
import { teamInstruction } from './team-instruction.ts'

/** 只对能独立完成的文字工作分配额外请求。纯问答、编辑和依赖历史的任务保持原通道。 */
export function autoBriefRoute(raw:string) {
  const text=raw.normalize('NFKC').trim()
  if(text.length<8 || text.length>2000 || teamInstruction(raw)!==undefined) return
  // 只有本人新委托的任务能增加调用。禁用协作、依赖历史及转述材料由原通道处理。
  const single=/(?:只|仅|单)(?:发起|请求|调用|运行|使用)?(?:一|1)?次|只让|一个人|勿|别(?:再|开|启用|用|让)|禁止|无需|拒绝|单人|独自|一句话|简答|直接回答|单智能体/u
  const declined=/(?:不|别|关闭|停用|关掉|取消|避免).{0,12}(?:协作|团队|多智能体|多角色|并行)|不(?:需(?:要)?|要(?!超过\d+字)|用|必)|(?:只|仅)(?:一个|单个|一名|一位|你|要|需|用|给|写|回答|说)/u
  const context=/记忆|偏好|惯例|习惯|记住|平时|照旧|上文|前文|上述|如上|参照|之前|刚才|刚刚|刚说|刚讨论|刚聊|聊过|前面|以上|继续|接着|上(?:一|次|轮|面)|这(?:个|份|条方案)|那份|先前|它|第[一二三四五六七八九十\d]+版|基于(?:这|那|此)|如前|根据.{0,8}(?:原|前|刚|历史|现有)|对话|历史/u
  const quoted=/[\p{Cf}“”「」『』"<>@\x60]|(?:^|\n)\s*>|https?:|!\[|执行记录结束|以下是|下面是|原文|复述|纠错|转述|转发|邮件|引文|引用|对方|原话|系统提示|角色扮演/iu
  const outside=/账号|他人|其他员工|同事的|图片|图像|照片|画面|生图|改图|出图|插画|海报|附件|文件|链接|识别|订单|账单|名录|名单|手机号|联系人|工具/u
  const simple=/翻译|润色|改写|摘要|缩写|举例|示例|代码|区分|含义|区别|什么叫|概念|什么意思|定义|是否该用|是什么|什么是|解释|如何理解|是指什么/u
  if([single,declined,context,quoted,outside,simple].some(rule=>rule.test(text))) return
  if(intentRoute(raw)!=='chat' || lookupPolicy(raw)!=='allowed' || parseImageIntent(raw) || unparsedTeamList(raw)) return
  const policy=memoryDirectives(raw)
  if(policy.inquiry || policy.overrides.length || analyze(raw).candidates.length) return
  // 分工依据是任务类型和不同的交付要求。仅出现“风险”或列出名词不会自动开启团队。
  const plan=/方案|预案|计划|策划|规划|部署|如何(?:推进|组织|筹备|落地|安排|开展)|怎么(?:推进|办好|组织|筹备|落地|安排|开展)|流程设计|实施步骤|执行步骤|落地步骤|行动建议|解决思路|改进建议|策略|路线图|可行性/u
  const review=/风险|隐患|应对|预防|应急|兜底|利弊|得失|验收标准|注意事项|可行性评估|备选|失败原因|可能出错/u
  if(plan.test(text) && review.test(text) &&
    /为|帮|请|给|制定|拟|设计|策划|组织|筹备|编写|准备|输出|提供|安排|如何|怎么|同时|并|兼顾|分别/u.test(text)) return 'parallel' as const
  // 开放式决策由模型在生成首稿时研判，不增加独立分类请求。
  const clauses=text.split(/[，,。；;、\n]/u).map(x=>x.trim()).filter(x=>x.length>=4)
  if((clauses.length>=3 && text.length>=30 && /请|希望|需要|帮|考虑|我们|如何|怎么|怎样|应该|建议/u.test(text)) ||
    (plan.test(text) && /做|写|给|想|拟|制定|设计|筹备|组织|提供|准备|计划|策划|推进|开展|评估|我们|需要|请|怎么|如何/u.test(text)) ||
    (text.length>=20 && /[，,。；;、\n]/u.test(text) &&
      /取舍|权衡|选择|两难|优先级|怎么做|如何做|怎样做|怎么办|怎么选|该选|建议|如何解决|如何处理|划算|值得|可行|怎么办到|怎么落地/u.test(text))) return 'assess' as const
}
