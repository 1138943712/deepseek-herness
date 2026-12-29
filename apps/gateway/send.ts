/** 分支标识只在本次调度中去重。持久身份和重放检查仍由调用方的员工事务负责。 */
export class Send<T> {
  readonly key:string
  readonly input:T
  constructor(key:string,input:T) {
    this.key=key
    this.input=input
  }
}

interface Limits { concurrency:number; signal?:AbortSignal }

/** 动态分派，按输入顺序收集。只领取一次，等待所有已启动的分支结算，不重试外部副作用。 */
export async function fanOut<T,R>(jobs:readonly Send<T>[],limits:Limits,
  run:(input:T,index:number,signal?:AbortSignal)=>Promise<R>):Promise<PromiseSettledResult<R>[]> {
  const {concurrency,signal}=limits
  if(!Number.isSafeInteger(concurrency) || concurrency<1 || concurrency>5)
    throw new RangeError('并发数应为 1 至 5 的整数')
  const seen=new Set<string>()
  const pending=jobs.map(({key,input})=>{
    if(!key.trim() || seen.has(key)) throw new Error('分支标识为空或重复')
    seen.add(key)
    return input
  })
  const results:PromiseSettledResult<R>[]=[]
  let cursor=0
  async function worker() {
    while(cursor<pending.length) {
      const index=cursor++
      try {
        signal?.throwIfAborted()
        results[index]={status:'fulfilled',value:await run(pending[index],index,signal)}
      } catch(reason) {
        results[index]={status:'rejected',reason}
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,pending.length)},worker))
  return results
}
