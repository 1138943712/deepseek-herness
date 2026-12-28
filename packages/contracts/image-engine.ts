/** 任务登记时固定执行方式，任何失败均不能隐式切换到收费服务。 */
export const ImageEngine = { Provider: 10, Local: 20 } as const
export type ImageEngineCode = typeof ImageEngine[keyof typeof ImageEngine]

export const imageEngineRegistry = {
  engineCode: {
    field: 'app.image_task.engine_code',
    codes: ImageEngine,
    labels: { 10: '服务商适配器或原模拟', 20: '本地纯色换背景' },
    introducedIn: 12, deprecatedIn: null, defaultValue: 10, nullMeaning: null,
  },
} as const
