/** 仅识别本人消息开头的独立指令。正文、引号、记忆或工具内容不能开通协作。 */
export function teamInstruction(text:string) {
  return /^\s*(?:请)?(?:多智能体协作|协作处理)\s*[:：]\s*([\s\S]*)$/u.exec(text)?.[1].trim()
}

/** 仅解析显式协作指令的正文。undefined 走旧流程，空数组要求补正，避免把有歧义的清单当成额外付费分工。 */
export function parallelAssignments(question:string):string[]|undefined {
  const [heading,...lines]=question.split(/\r\n?|\n/u).map(line=>line.trim()).filter(Boolean)
  const marker=/^并行分工(?:[ \t]*[:：](.*))?$/u.exec(heading)
  if(!marker) return
  if(lines.length<2 || lines.length>5) return []
  const shared=marker[1]?.trim()
  const assignments:string[]=[]
  const seen=new Set<string>()
  for(const [index,line] of lines.entries()) {
    const match=/^([1-5])(?:[、)）]|[.．](?!\d))\s*(.+)$/u.exec(line)
    if(!match || Number(match[1])!==index+1) return []
    const task=match[2].trim()
    const key=task.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')
    if(!key || seen.has(key)) return []
    seen.add(key)
    assignments.push(shared?shared+'\n'+task:task)
  }
  return assignments
}
