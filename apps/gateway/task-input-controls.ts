import { taskOptions } from './task-data-rows.ts'
import { parseScalar } from './task-input-rows.ts'

// 除这些经过归一化的展示条件外，前轮提示语、格式、个人习惯与授权均不继承。
export interface Controls {order?:string;group?:string;filter?:string;limit?:string}

function conditions(raw:string) {
  const options=taskOptions(raw)
  const text=raw.normalize('NFKC').replace(/\s/gu,'')
  const control:Controls={}
  if(/取消(?:全部|所有)(?:条件|要求)|恢复原始数据/u.test(text)) return {order:'',group:'',filter:'',limit:''}
  if(/(?:取消|不再|不要|不用|别)(?:按数量)?排序|原(?:来)?顺序/u.test(text)) control.order=''
  else if(options.sort) control.order=(/分单位|按单位/u.test(text)?'按单位':'')+(options.direction>0?'数量升序':'数量降序')

  if(/(?:取消|不再|不要|不用|别)(?:按店铺)?分组|合并统计/u.test(text)) control.group=''
  else if(options.grouped) control.group=options.byLabel?'按标签分组':/按(?:店铺|门店)/u.test(text)?'按店铺分组':'分组统计'

  if(/(?:取消|不再|不要|不用|别)(?:筛选|过滤)|全部数量|显示全部/u.test(text)) control.filter=''
  else if(options.filter.length) {
    const clauses:string[]=[]
    for(const {operator,threshold,unit} of options.filter) {
      const value=parseScalar(threshold+unit)
      // 无法校验的阈值保留为缺值条件，下一轮继续要求补全；只有明确取消才能清除筛选。
      clauses.push('数量'+operator+(value?value.quantity+value.unit:''))
    }
    control.filter=(/分单位|按单位/u.test(text)?'按单位':'')+clauses.join(options.alternative?'或者':'，')
  } else if(options.filterAsked && !options.sort && !options.dedup) control.filter='数量等于'
  if(/全部(?:行|项)|显示全部|取消(?:条数)?限制/u.test(text)) control.limit=''
  else if(options.top!==undefined) control.limit='前'+options.top+'条'
  return control
}

export function inheritControls(previous:Controls,raw:string) {
  const current=conditions(raw)
  const inherited=Object.entries(previous)
    .filter(([key,value])=>value && !Object.hasOwn(current,key))
    .map(([,value])=>value)
  return {controls:{...previous,...current},directives:inherited.join('，')}
}
