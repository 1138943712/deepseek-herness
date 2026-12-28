/** 仅这类预置业务提示可以回传，其他异常不回显原文。 */
export class TaskIssue extends Error {}

/** 本地数量与金额统一用八位定点数，整个运算过程不经过二进制浮点。 */
export const scale=100_000_000n
export const quantityPattern=/^-?\d{1,18}(?:\.\d{1,8})?$/u

export function amount(s:string) {
  if(!quantityPattern.test(s)) throw new TaskIssue('数字最多支持十八位整数和八位小数。')
  const [whole,fraction='']=s.replace(/^-/u,'').split('.')
  const value=BigInt(whole)*scale+BigInt(fraction.padEnd(8,'0'))
  return s[0]==='-'?-value:value
}

export function decimal(value:bigint) {
  const magnitude=(value<0n?-value:value).toString().padStart(9,'0')
  const fraction=magnitude.slice(-8).replace(/0+$/u,'')
  return (value<0n?'-':'')+magnitude.slice(0,-8)+(fraction?'.'+fraction:'')
}

/** 仅在向用户展示时四舍五入，负值的绝对值也按相同规则舍入。 */
export function ratio(n:bigint,d:bigint) {
  if(!d) throw new TaskIssue('除数不能为零，请核对原始算式。')
  const a=n<0n?-n:n
  const b=d<0n?-d:d
  const rounded=(a*scale+b/2n)/b
  return {value:decimal((n<0n)!==(d<0n)?-rounded:rounded),rounded:a*scale%b!==0n}
}

// 分数参与中间运算，避免 1÷3×3 被逐步截断。文法只接受数字、括号、四则运算和百分数。
type Fraction={n:bigint;d:bigint}
export function calculate(expression:string) {
  if(!expression.trim() || expression.length>256 || /[^\d.\-+*/%()×÷\s]/u.test(expression))
    throw new TaskIssue('请提供不超过 256 字的四则算式。')
  const entries=expression.replaceAll('×','*').replaceAll('÷','/').match(/\d+(?:\.\d+)?|[^\s]/gu)??[]
  let index=0
  const invalid=()=>new TaskIssue('请核对算式的数字、括号和运算符。')
  function factor(depth:number):Fraction {
    if(depth>24) throw invalid()
    const sign=entries[index]==='-'||entries[index]==='+'?entries[index++]:'+'
    let result:Fraction
    const current=entries[index++]
    if(current==='(') {
      result=sum(depth+1)
      if(entries[index++]!==')') throw invalid()
    } else {
      if(!current || !quantityPattern.test(current)) throw invalid()
      result={n:amount(current),d:scale}
    }
    if(sign==='-') result.n=-result.n
    if(entries[index]==='%') {
      result.d*=100n
      index++
    }
    return result
  }
  function product(depth:number):Fraction {
    const left=factor(depth)
    while(entries[index]==='*' || entries[index]==='/') {
      const op=entries[index++]
      const {n,d}=factor(depth)
      if(op==='/' && n===0n) throw new TaskIssue('除数不能为零，请核对原始算式。')
      left.n*=op==='*'?n:d
      left.d*=op==='*'?d:n
    }
    return left
  }
  function sum(depth:number):Fraction {
    const left=product(depth)
    while(entries[index]==='+' || entries[index]==='-') {
      const op=entries[index++]
      const {n,d}=product(depth)
      left.n=left.n*d+(op==='+'?n:-n)*left.d
      left.d*=d
    }
    return left
  }
  const {n,d}=sum(0)
  if(index!==entries.length) throw invalid()
  return ratio(n,d)
}
