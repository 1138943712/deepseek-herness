/** 个人工作区不接收管理配置。独立 admin 请求和响应共用可执行契约。 */
export const agentSettingsPath = '/api/v1/agent-settings'
export interface AgentSettings {
  /** 首次中断后允许自动继续的整小时数，从 1 至 168。 */
  recoveryHours: number
  /** 服务端签发的配置版本，修改时必须提交原值。 */
  configVersion: number
}

/** 同时由网关和独立管理页调用，浏览器内不依赖模块全局变量。 */
export function isAgentSettings(input: unknown): input is AgentSettings {
  return !!input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 2 &&
    'recoveryHours' in input && typeof input.recoveryHours === 'number' && Number.isInteger(input.recoveryHours) &&
    input.recoveryHours >= 1 && input.recoveryHours <= 168 &&
    'configVersion' in input && typeof input.configVersion === 'number' && Number.isInteger(input.configVersion) &&
    input.configVersion > 0 && input.configVersion <= 2147483647
}
