import { record } from '../../packages/contracts/memory.ts'

/** 仅瞬时失败的本地纯读可再次执行。模型调用、参数错误、取消、撤权都不能进入此路径。 */
export async function retryRead<T>(read:()=>Promise<T>,signal:AbortSignal,retries:number,retry:()=>void|Promise<void>) {
  for(let attempt=0;;attempt++) {
    signal.throwIfAborted()
    try { return await read() }
    catch(error) {
      if(signal.aborted || attempt>=retries || !record(error) ||
         !['EAGAIN','ETIMEDOUT','EBUSY','EINTR'].includes(String(error.code))) throw error
      await retry()
    }
  }
}
