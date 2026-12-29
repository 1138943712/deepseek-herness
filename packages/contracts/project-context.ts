import type { Work } from './work-records.ts'

/** 项目内部记录只从已保存的生效条件读取。工作区和网关共用格式，旧稿仍能按原样打开。 */
export function projectContext() {
  const headings=['项目资料','项目决策','项目约束','项目待办','已完成待办'] as const
  type Heading=typeof headings[number]
  const marker=new RegExp('。('+headings.join('|')+')[:：] *([\\p{Script=Han}A-Za-z0-9 、，,。]{2,100}?)[，,]其余内容保持不变(?=。|$)','gu')
  function sections(brief:string) {
    const entries=Array.from(brief.matchAll(marker),match=>({
      heading:match[1] as Heading, text:match[2].trim(), start:match.index, end:match.index+match[0].length,
    }))
    let goal='',from=0
    for(const entry of entries) {
      goal+=brief.slice(from,entry.start)
      from=entry.end
    }
    goal+=brief.slice(from)
    return {goal,entries}
  }
  function finish(brief:string,task:string) {
    const open=sections(brief).entries.filter(item=>item.heading==='项目待办' && item.text===task)
    if(open.length!==1) return
    const {start}=open[0]
    return brief.slice(0,start+1)+'已完成待办'+brief.slice(start+1+'项目待办'.length)
  }
  type Version=Pick<Work,'brief'|'answer'|'versionNo'|'rootId'>
  /** 仅返回两稿首尾相同部分之间的差异。限长并标明省略，不推断业务含义。 */
  function compare(before:Version,after:Version) {
    if(before.rootId!==after.rootId || before.versionNo===after.versionNo) throw Error('请选择同一项目的两个不同版本。')
    const lines=['第 '+before.versionNo+' 版 → 第 '+after.versionNo+' 版（本地对比）']
    function diff(title:string,left:string,right:string) {
      if(left===right) {lines.push(title+'相同。');return}
      const a=Array.from(left),b=Array.from(right)
      let i=0,j=0
      while(i<a.length && i<b.length && a[i]===b[i]) i++
      while(j<a.length-i && j<b.length-i && a[a.length-1-j]===b[b.length-1-j]) j++
      const excerpt=(text:string[])=>{
        const range=text.slice(i,text.length-j)
        if(!range.length) return '（空）'
        if(range.length<=800) return range.join('')
        return range.slice(0,400).join('')+'…（中间省略 '+(range.length-800)+' 字）…'+range.slice(-400).join('')
      }
      lines.push(title+'由 '+a.length+' 字变为 '+b.length+' 字，从第 '+(i+1)+' 字起有变化。',
        '原内容「'+excerpt(a)+'」','现内容「'+excerpt(b)+'」')
    }
    diff('生效条件',before.brief,after.brief)
    diff('成稿',before.answer,after.answer)
    return lines.join('\n')
  }
  return {headings,sections,finish,compare}
}
