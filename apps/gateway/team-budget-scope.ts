import { validLabel } from './task-input-rows.ts'

type Scope={labels?:string[];forbidden:string[];uncertain:boolean}
const numbered=/(?:列出|安排|分配给|包含|包括|分为|用于|限于)([^:]{1,128}?)(?:这|共)?[一二三四五六七八两1-8][项笔](?:开支|支出|费用|预算|成本|明细)/u
const specified=/(?:指定(?:开支|支出|费用|科目|项目)|(?:开支|支出|费用|科目|项目|经费|预算)(?:只能|只可|只允许|仅能|仅可|仅限|限于|限为|限定|只含|仅含|分别为|必须包括|必须包含|必须含|指定)|(?:只准|只允许|只能|仅可|仅允许)(?:购买|采购|购置|列支))(?:用于|使用|包括|包含|列出|限于|设为|选择|是|为|有|于)?:?(.*)$/u
const explicitList=/(?:^(?:仅限于?|分别为)|(?:开支|支出|费用|科目|项目)(?:为|是|包括|包含|:)):?(.+)$/u
const ban=/(?:禁购|不含|不包括|不列入|(?:禁止|严禁|不得|不要|不许|不准|不能|不可|请勿|无需|不允许|不)(?:再|另行|另)?(?:购买|采购|购置|购入|列支|买|购|计入|包含)):?(.*)$/u
const buying=/(?:购买|采购|购置|购入|另购|添购|买)/u
const negative=/(?:禁购|不含|禁止|严禁|不得|不要|不许|不准|不能|不可|请勿|无需|不允许|不再|不购|不买|未购|未买)/u
const conditional=/(?:若|假如|如果|如遇|如需|如有|倘若|假设|条件下|视情况|一旦|只有在|前提是|当[^,]{1,24}时)[^。;!?\n]*(?:元|¥|经费|预算|价格|费用)/u
const subject=(term:string)=>term.replace(/(?:费用?|支出|开支)$/u,'')||term

function names(text:string,exclude=false) {
  const parts=text.replace(/(?:这|共)?[一二三四五六七八两1-8][项笔](?:费用|开支|支出)?$/u,'')
    .split(exclude?/、|以及|或者|[与和及或]/u:/、|以及|[与和及]/u)
  if(parts.length>8 || new Set(parts).size!==parts.length || parts.some(label=>
    !validLabel(label) || !/^[\p{Script=Han}a-zA-Z]{1,16}$/u.test(label) ||
    /待定|任选|任意|任何|所有|一切|各类|或|之一|其他|其它|等|至少|至多|单价|原价|若|如果|禁止|不得|必须|购买|采购|预算|开支|支出/u.test(label)))return
  return parts
}

/** 只处理本轮明确的费用清单。无法分清限制、价格条件或有多份清单时，不能退回默认科目。 */
export function budgetScope(source:string):Scope {
  const scope:Scope={forbidden:[],uncertain:false}
  for(const sentence of source.split(/[。;!?\n]/u)) {
    if(/原价|原报价|旧价|原定价|原预算/u.test(sentence) || conditional.test(sentence))
      scope.uncertain=true
    for(const clause of sentence.split(/,|(?:并且|并|且)(?=禁止|严禁|不得|不许|不可|不能|不要|请勿)/u)) {
      const denied=ban.exec(clause)
      if(denied) {
        const terms=names(denied[1],true)
        if(!terms)scope.uncertain=true
        else scope.forbidden.push(...terms.map(subject))
        continue
      }
      const listed=/[、与和及]/u.test(clause) && !/[元¥]/u.test(clause)?explicitList.exec(clause):null
      const list=specified.exec(clause)??numbered.exec(clause)??listed
      if(list) {
        const labels=names(list[1])
        if(!labels || scope.labels)scope.uncertain=true
        else scope.labels=labels
      } else if(/(?:费用|支出|开支|科目)(?:只|仅|限(?!额)|必须|指定)|(?:仅限|指定|分别为|包括|包含|用于)[^,。]*、/u.test(clause))
        scope.uncertain=true
    }
  }
  return scope
}

/** 只向调用者返回是否冲突。普通路径也需要按实际明细核对，不能只数金额。 */
export function scopeConflict(scope:Scope,labels:string[],answer='') {
  if(scope.uncertain)return true
  if(scope.labels && (labels.length!==scope.labels.length || scope.labels.some(label=>!labels.includes(label))))return true
  if(!scope.forbidden.length && !scope.labels)return false
  if(labels.some(label=>scope.forbidden.some(word=>label.includes(word))))return true
  for(const part of answer.split(/[,。;!?\n]|但|改为|改成|转而/u)) {
    if(!buying.test(part) || negative.test(part))continue
    if(scope.forbidden.some(word=>part.includes(word)))return true
    if(scope.labels && !scope.labels.some(label=>part.includes(subject(label))))return true
  }
  return false
}
