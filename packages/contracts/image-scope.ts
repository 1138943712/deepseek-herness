/** 按登记时的用途区分真实生图。NULL 留给兼容任务，不能靠改配置升级旧任务。 */
export const ImageScope = { SelfService: 20 } as const

export const imageScopeRegistry = {
  requestScopeCode: {
    field: 'app.image_task.request_scope_code',
    codes: ImageScope,
    labels: { 20: '本人自助真实生图' },
    introducedIn: 7, deprecatedIn: null, defaultValue: null, nullMeaning: '兼容原有模拟或验收任务',
  },
} as const
