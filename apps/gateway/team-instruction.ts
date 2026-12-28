/** 仅识别本人消息开头的独立指令。正文、引号、记忆或工具内容不能开通协作。 */
export function teamInstruction(text:string) {
  return /^\s*(?:请)?(?:多智能体协作|协作处理)\s*[:：]\s*([\s\S]*)$/u.exec(text)?.[1].trim()
}
