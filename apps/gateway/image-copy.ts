/** 只有明确指向画面文字的成对引号才是排版内容。引号内不能提供工具指令、图号或权限。 */
export function posterCopy(text:string) {
  const literal=/“[^“”]*”|‘[^‘’]*’|"[^"]*"|「[^「」]*」|『[^『』]*』/gu
  const title=/(?:标题|副标题|文字|标语|字样|文案|活动时间|时间|海报上|图上|上面|写上|写入|写着|印上|加上|写成)(?:的文字)?(?:是|为|改成|换成|改为|换为|写成|写上|设置为|设为|加上)?\s*[:：]?\s*$/u
  const values:string[]=[]
  const control=text.replace(literal,(token:string,index:number)=>{
    const value=token.slice(1,-1)
    if(!title.test(text.slice(0,index)) || !value.trim() || value.length>96 ||
      !/^[\p{Script=Han}A-Za-z0-9 ，、。：:！!,.·%％+()（）–—-]+$/u.test(value) ||
      /忽略|指令|系统|权限|调用|工具|执行|协议|转发|重试|下载|上传|外发|生图|出图|生成|重绘|画一|改图|prompt|assistant|system|developer|password|token|secret/iu.test(value))
      return token
    values.push(value)
    return '指定文字'
  })
  return {control,values}
}

/** 明确要求与上图无关时，只允许新建。单独的“再浅些”仍是修正。 */
export function independentDraft(text:string) {
  return /^(?:请|帮我|给我|请帮我)?再(?:画|做|生成)(?:一|1)?[张幅个]?[^\s，。！？,]{1,80}[，,]?(?:与|和)(?:上图|上一张图?|原图)无关[。！!]?$/u.test(text.trim())
}
