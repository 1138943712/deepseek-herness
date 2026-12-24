/** 原文只在待处理与处理中存在，其他状态均为不可重新提交的终态。 */
export const ReviewStatus = {
  Pending: 10, Running: 20, Done: 30, Skipped: 40, Failed: 50, Cancelled: 60,
} as const

export const reviewEnumRegistry = {
  statusCode: {
    field: 'app.memory_review.status_code',
    codes: ReviewStatus,
    labels: { 10: '待处理', 20: '处理中', 30: '完成', 40: '已跳过', 50: '失败', 60: '已取消' },
    introducedIn: 3, deprecatedIn: null, defaultValue: undefined, nullMeaning: undefined,
  },
} as const
