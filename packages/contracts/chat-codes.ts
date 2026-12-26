/** 每名员工按原消息和模型请求步骤登记一次。结果不明时停止，不重发。 */
export const ChatStatus = { Registered: 10, Completed: 20, Unconfirmed: 30 } as const

export const chatEnumRegistry = {
  statusCode: {
    field: 'app.chat_usage.status_code',
    codes: ChatStatus,
    labels: { 10: '已登记待核实', 20: '已完成', 30: '失败或结果不明' },
    introducedIn: 6, deprecatedIn: null, defaultValue: undefined, nullMeaning: undefined,
  },
} as const
