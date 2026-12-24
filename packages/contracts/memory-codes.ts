/** PostgreSQL 迁移 2 起使用的记忆字典。编码不代表优先级或新旧顺序。 */
export const MemoryKind = { Personal: 10, Image: 20, Warning: 30 } as const
export const MemoryStatus = { Pending: 10, Active: 20, Disabled: 30, Replaced: 40 } as const
export const MemoryTopic = {
  Order: 10, Statistics: 20, Format: 30, Language: 40, Length: 50, Title: 60,
  Background: 110, Light: 120, Composition: 130, Props: 140, Tone: 150, TextArea: 160,
  Scale: 210, Shape: 220, Color: 230,
} as const

export const topicLabels: Record<number, string> = {
  10: '清单顺序', 20: '统计方式', 30: '回答格式', 40: '回答语言', 50: '回答长短', 60: '标题风格',
  110: '背景', 120: '光线', 130: '构图', 140: '道具', 150: '色调', 160: '文字区',
  210: '刻度核对', 220: '形状核对', 230: '颜色核对',
}

const version = { introducedIn: 2, deprecatedIn: null, defaultValue: undefined, nullMeaning: undefined } as const
export const memoryEnumRegistry = {
  kindCode: {
    ...version, field: 'app.memory_version.kind_code', codes: MemoryKind,
    labels: { 10: '个人', 20: '生图', 30: '失真提醒' },
  },
  statusCode: {
    ...version, field: 'app.memory_version.status_code', codes: MemoryStatus,
    labels: { 10: '待观察', 20: '生效', 30: '停用', 40: '已被替代' },
  },
  topicCode: { ...version, field: 'app.memory_version.topic_code', codes: MemoryTopic, labels: topicLabels },
} as const
