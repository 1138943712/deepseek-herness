/** 只有原话以指定查询开头才可进入专用入口。CSV 后续行完全按材料处理。 */
export function connectorQuery(text:string) {
  return /^\s*(?:请)?(?:查询外部指标[：:]|核对CSV行数(?:[：:]|\r?\n))/iu.test(text)
}
export function externalLabel(text:string) {
  return /^(?:请)?查询外部指标[：:][ \t]*([\p{Script=Han}a-zA-Z0-9]{1,24})[。？?]?$/u.exec(text.trim())?.[1]
}
