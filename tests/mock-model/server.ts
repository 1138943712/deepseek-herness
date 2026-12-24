import { createModelServer } from '../../apps/pilot/model.ts'
import { metrics } from '../../apps/pilot/monitor.ts'

/** 测试入口不绑定工作区套接字，不会触发真实对话。 */
export function createMockModelServer(monitor = metrics) {
  return createModelServer(monitor)
}

if (import.meta.main) createMockModelServer().listen(19090, '127.0.0.1')
