/** 普通对话按员工和事件登记一次。结果不明也不允许重复调用。 */
export const ChatStatus = { Registered: 10, Completed: 20, Unconfirmed: 30 } as const

export const chatEnumRegistry = {
  statusCode: {
    field: 'app.chat_usage.status_code',
    codes: ChatStatus,
    labels: { 10: '已登记待核实', 20: '已完成', 30: '失败或结果不明' },
    introducedIn: 6, deprecatedIn: null, defaultValue: undefined, nullMeaning: undefined,
  },
} as const
