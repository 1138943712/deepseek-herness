/** 共享数字枚举。键名供代码使用，数值兼容数据库和内部接口，中文标签用于展示与核对库内注释。 */
export const BindingSlot = { A: 10, B: 20 } as const
export const BindingStatus = { Enabled: 10, Disabled: 20 } as const
export const AuditAction = {
  Login: 10, Logout: 20, PermissionChange: 30, MemoryChange: 40, AssetAccess: 50,
  ImageSubmit: 60, Reconcile: 70, Settlement: 80, Operations: 90, AuditRead: 100,
} as const
export const AuditOutcome = { Success: 10, Denied: 20, Error: 30, Pending: 40 } as const
export const Reason = {
  InvalidField: 40001, InvalidAsset: 40020, UnsupportedImageOptions: 40030, Unauthenticated: 40101,
  Forbidden: 40301, NotFound: 40401, Conflict: 40901, StaleVersion: 40902, InactiveMemory: 40910,
  TooFrequent: 42901, OverLimit: 42940, InternalError: 50001, Unavailable: 50301, LimitUnavailable: 50340,
} as const

function dictionary<T extends Record<string, number>>(
  field: string, codes: T, labels: Record<T[keyof T], string>, nullMeaning?: string,
) {
  return {
    field, codes, labels, defaultValue: nullMeaning ? null : undefined, nullMeaning,
    introducedIn: 1, deprecatedIn: null,
  } as const
}

export const enumRegistry = {
  slotCode: dictionary('app.employee_binding.slot_code', BindingSlot, { 10: 'A', 20: 'B' }),
  statusCode: dictionary('app.employee_binding.status_code', BindingStatus, { 10: '启用', 20: '停用' }),
  auditActionCode: dictionary('app.audit_event.audit_action_code', AuditAction, {
    10: '登录', 20: '退出', 30: '权限变更', 40: '记忆变更', 50: '素材访问',
    60: '生图提交', 70: '原单核对', 80: '额度与结算', 90: '运维变更', 100: '审计查阅',
  }),
  auditOutcomeCode: dictionary('app.audit_event.audit_outcome_code', AuditOutcome, {
    10: '成功', 20: '拒绝', 30: '异常', 40: '待核对',
  }),
  reasonCode: dictionary('app.audit_event.reason_code', Reason, {
    40001: '字段错误或缺失', 40020: '素材格式或尺寸不符合要求', 40030: '模型不支持当前参数组合',
    40101: '未登录或登录过期', 40301: '当前账号无此功能权限', 40401: '对象不存在或不属于本人',
    40901: '重复键参数冲突', 40902: '编辑版本过期', 40910: '本人记忆已停用',
    42901: '操作过频', 42940: '员工日月上限或验收名额不足', 50001: '服务内部异常',
    50301: '服务暂不可用', 50340: '无法核算额度',
  }, '无错误'),
} as const
