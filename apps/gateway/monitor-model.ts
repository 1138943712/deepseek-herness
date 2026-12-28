import { ImageMode, imageModel } from '../../packages/contracts/image.ts'
import { metrics } from '../pilot/monitor.ts'

/** 每次调用独立计时。观测不重放、转换或保存回执，任务结果由作业事务单独统计。 */
export async function measureModel<T>(
  model: 'deepseek-flash' | 'grsai' | 'mock',
  operation: 'chat' | 'review' | 'vision' | 'optimize' | 'submit' | 'query' | 'download' | 'archive',
  retry: boolean,
  invoke: () => Promise<T>,
  accepted: (result: T) => boolean,
  monitor = metrics,
): Promise<T> {
  const name = model === 'deepseek-flash' ? 'deepseek deepseek-flash' : model + ' ' + imageModel
  const finish = monitor.begin('model ' + name + ' ' + operation, retry)
  try {
    const result = await invoke()
    finish(accepted(result) ? 'ok' : 'protocol')
    return result
  } catch (error) {
    finish(error instanceof Error && /^(TimeoutError|AbortError)$/u.test(error.name) ? 'timeout' : 'service')
    throw error
  }
}

export function imageProvider(mode: 10 | 20) {
  return mode === ImageMode.Live ? 'grsai' : 'mock'
}
