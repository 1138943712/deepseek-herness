import type { workData, WorkQuery, WorkTable } from './workfile.ts'

/** 解析器只接收员工在本页填写的指令，不将文件名、列名或正文解释为指令。 */
export interface AnalysisScope {
  source:string
  from?:string
  to?:string
  document?:boolean
  confirmed?:boolean
}
export interface AnalysisEvidence {
  rows:string[][]
  groups?:string[][]
  summary:string[]
}
type Role='previous'|'current'|'stock'|'unitCost'
type Metric=Role|'amount'|'drop'
type Measure={n:bigint;d:bigint}
type Test={metric:Metric;label:string;op:string;limit:bigint}
type Sort={metric:Metric;ascending:boolean}

/** 仅在当前浏览器页面运行。按需建立本地执行计划，先校验完整条件，再筛选、分组、复核。 */
export function workfileAgent(data:ReturnType<typeof workData>) {
  const labels={stock:'库存',previous:'上期销量',current:'本期销量',unitCost:'单位成本',amount:'库存金额',drop:'销量降幅'}
  const normalize=(text:string)=>text.normalize('NFKC').replace(/\s/gu,'').toLowerCase()
  const roles:Role[]=['stock','previous','current','unitCost']
  const numbers='(\\d{1,15}(?:\\.\\d{1,4})?)'
  const operations='(大于等于|小于等于|不超过|不少于|不高于|不低于|不小于|不大于|大于|高于|超过|多于|低于|小于|少于|至少|至多|等于|>=|<=|≥|≤|>|<|=)'
  const condition=new RegExp('^(.{1,24}?)'+operations+numbers+'([件个元%]?)$','u')
  const inverted=new RegExp('^(.{1,24}?)(?:在)?'+numbers+'([件个元%]?)(以上|以下|以内)$','u')
  const threshold:Record<string,string>={
    '大于等于':'≥','小于等于':'≤','不超过':'≤','不少于':'≥','不高于':'≤','不低于':'≥','不小于':'≥','不大于':'≤',
    '大于':'>','高于':'>','超过':'>','多于':'>','小于':'<','低于':'<','少于':'<',
    '至少':'≥','至多':'≤','等于':'=','>=':'≥','<=':'≤','以上':'≥','以下':'≤','以内':'≤',
  }
  const compare=(a:Measure,b:Measure)=>a.n*b.d-b.n*a.d
  function plan(input:WorkTable,instruction:string,query:WorkQuery,scope:AnalysisScope) {
    if(instruction.length>500) throw Error('请将本次分析要求缩短至 500 字以内。')
    const lower=input.sourceRows[0],upper=input.sourceRows.at(-1)
    if(!lower || !upper || input.sourceRows.length!==input.rows.length) throw Error('源数据为空或行号不完整。')
    function bound(text:string|undefined,otherwise:number) {
      if(!text?.trim()) return otherwise
      if(!/^\d{1,10}$/u.test(text) || Number(text)<lower || Number(text)>Number(upper))
        throw Error('请选择来源序号 '+lower+' 至 '+upper+' 范围内的记录。')
      return Number(text)
    }
    const start=bound(scope.from,lower),end=bound(scope.to,upper)
    if(start>end) throw Error('起始序号不能大于结束序号。')
    const selected=roles.map(role=>query[role]).filter(index=>index!==undefined)
    if(selected.some(i=>!Number.isInteger(i) || i<0 || i>=input.columns.length) ||
      selected.length!==new Set(selected).size) throw Error('各指标需选择不同的有效列。')
    const fields=input.columns.map(normalize)
    const locate=(name:string)=>{
      const indexes=fields.flatMap((header,i)=>header===name?[i]:[])
      if(indexes.length!==1) throw Error('请使用唯一的完整列名，无法确定“'+name+'”对应哪一列。')
      return indexes[0]
    }
    const need=new Set<Role>()
    function metric(name:string):Metric {
      if(/^(?:上期|上月|上周|前期)销量$/u.test(name)) return 'previous'
      if(/^(?:销量|(?:本期|本月|本周|当期|当前|最?近\d+天|过去\d+天|近\d+日)销量)$/u.test(name)) return 'current'
      if(/^(?:当前|可用|实际|现有)?库存(?:量|数量|数)?$/u.test(name)) return 'stock'
      if(/^(?:单位成本|成本|成本价|成本单价|采购价)$/u.test(name)) return 'unitCost'
      if(/^(?:库存金额|库存成本|金额|货值|库存总额)$/u.test(name)) return 'amount'
      if(/^(?:销量)?降幅$/u.test(name)) return 'drop'
      throw Error('请明确要分析库存、库存金额、单位成本、销量或降幅。')
    }
    function use(name:string):Metric {
      const value=metric(name)
      if(value==='drop') {need.add('previous');need.add('current')}
      else if(value==='amount') {need.add('stock');need.add('unitCost')}
      else need.add(value)
      if(!scope.confirmed && (value==='current' || value==='previous' || value==='stock')) {
        const idx=query[value]
        const period=(text:string)=>text.replace(/最近|过去/gu,'近').replace(/日/gu,'天')
          .match(/近\d+天|本月|本周|上周|上月|可用|实际/u)?.[0]
        if(idx!==undefined && period(name) && period(name)!==period(fields[idx]))
          throw Error('请核实“'+name+'”的统计口径，选择对应列并确认映射后再分析。')
      }
      return value
    }
    const tests:Test[]=[]
    let sort:Sort|undefined,group:number|undefined,keyword:string|undefined,duplicate:number|undefined
    let duplicateOnly=false,emptyOnly=false,top:number|undefined
    function add(name:string,op:string,raw:string,unit:string) {
      const value=use(name)
      const cash=value==='amount'||value==='unitCost'
      if(unit && (cash ? unit!=='元':value==='drop'?unit!=='%':!/^[件个]$/u.test(unit))) throw Error('数值单位与指标不匹配。')
      const n=data.decimal(raw,cash?4:value==='drop'?2:0)
      if(n===undefined || value==='drop' && n>10000n) throw Error('请检查数值与小数位。销量和库存使用整数，降幅最多 100%。')
      const symbol=threshold[op]??op
      tests.push({metric:value,label:labels[value]+' '+symbol+' '+raw+(cash?' 元':value==='drop'?'%':' 件'),op:symbol,limit:n})
    }
    function total(name:string) {
      const value=use(name)
      if(value==='drop'||value==='unitCost') throw Error('不能直接合计降幅或单价，请改为逐条计算或汇总库存金额。')
    }
    let requested=false
    const parts=normalize(instruction).replace(/(?<=\d),(?=\d{3}(?:\D|$))/gu,'').split(/[,、;。!?]|并且|同时|且|并(?=按|计算|排序|统计|导出|生成|检查)/u)
    for(const raw of parts) {
      if(!raw) continue
      const clause=raw.replace(/^(?:请|帮我|找出|筛选出?|选择|查看|列出|仅保留|再|先|最后|把|将)+/u,'')
        .replace(/的(?:商品|产品|记录|行|条目|数据|段落|内容|sku)$/u,'')
      if(/^(?:(?:生成|导出|下载|制作|输出)(?:为|成|一份)?(?:excel|xlsx|csv|word|pdf)?(?:文件|表格|分析报告|报表|报告|明细)?|全部(?:记录|数据)?|统计(?:行数|字数|段落|记录数|空白|空白格|缺失值)|检查(?:缺失值|空白|空值)|数据概况)$/u.test(clause)) {
        requested=true
        continue
      }
      const match=/^(?:查找)?(?:正文|段落|内容)?(?:包含|含有|含|匹配|关键词[:为]?|查找(?!重复|.{1,40}(?:重复项?|重复值|查重)$))[:]?(.{1,128})$/u.exec(clause)
      if(match) {
        if(keyword) throw Error('请只保留一个关键词。')
        keyword=match[1].replace(/^[“「"]|[”」"]$/gu,'')
        if(!keyword || query.keyword?.trim()) throw Error('请只保留一个关键词。')
        requested=true
        continue
      }
      if(/^(?:存在|有)?(?:空白格?|空值|缺失值|缺失项|缺失数据)(?:的)?(?:行|记录)?$/u.test(clause)) {
        emptyOnly=requested=true
        continue
      }
      const dup=/^(检查|统计|查找|仅显示)?(?:按)?(.{0,40}?)(?:查重|重复项?|重复值)$/u.exec(clause)
      const dupName=/^(检查|统计|仅显示|查找)?重复(?:的)?(.{1,40})$/u.exec(clause)
      if(dup || dupName) {
        duplicateOnly=!/^(?:检查|统计)/u.test(clause)
        if(duplicate!==undefined) throw Error('请只指定一个查重字段。')
        const field=dup?.[2]??dupName?.[2]
        duplicate=scope.document && (!field || field==='段落')?0:field?locate(field):fields.includes('sku')?locate('sku'):-1
        requested=true
        continue
      }
      if(scope.document) throw Error('文档仅支持查找正文关键词、重复段落和字数统计。请用表格进行数值分析。')
      const grouped=/^按(?:照)?(.{1,40}?)(?:分组|分类|汇总)(?:汇总|统计|计算)?(.*)$/u.exec(clause)
      if(grouped) {
        if(group!==undefined) throw Error('本次只支持一个分组字段。')
        group=locate(grouped[1])
        if(grouped[2]) total(grouped[2])
        requested=true
        continue
      }
      const ranking=/^(?:按(?:照)?|以)?(.{1,24}?)(降序|升序|从高到低|从低到高|从大到小|从小到大)(?:排(?:列|序))?(?:取?前(\d{1,5})(?:名|行|条)?)?$/u.exec(clause)
      if(ranking) {
        if(sort) throw Error('请只指定一个排序字段。')
        sort={metric:use(ranking[1]),ascending:/升序|低到高|小到大/u.test(ranking[2])}
        if(ranking[3]) top=Number(ranking[3])
        requested=true
        continue
      }
      const n=/^(?:取|仅显示)?前(\d{1,5})(?:名|行|条)?$/u.exec(clause)
      if(n) {top=Number(n[1]);continue}
      const aggregate=/^(?:计算|核算|合计|汇总|统计|求和)(?:总)?(.{1,24})$/u.exec(clause)
      if(aggregate) {
        if(/^(?:计算|核算)/u.test(clause)) use(aggregate[1])
        else total(aggregate[1])
        requested=true
        continue
      }
      const filter=condition.exec(clause)
      const inverse=inverted.exec(clause)
      if(filter) add(filter[1],filter[2],filter[3],filter[4])
      else if(inverse) add(inverse[1],inverse[4],inverse[2],inverse[3])
      else throw Error('暂不能确定“'+clause.slice(0,48)+'”的分析条件。请按示例明确指标、比较方式或分组列。')
      requested=true
    }
    if(!requested) throw Error('请填写本次分析要求。')
    if(top!==undefined && (!sort || !top || top>data.maxRows || group!==undefined)) throw Error('取前几条时请指定明细排序字段和有效条数，不能同时分组。')
    if(group!==undefined && sort && (sort.metric==='drop' || sort.metric==='unitCost')) throw Error('分组后请按库存、销量或库存金额排序。')
    if(query.minCost?.trim()) add('金额','≥',query.minCost,'元')
    if(query.minStock?.trim()) add('库存','≥',query.minStock,'件')
    if(query.drop?.trim()) add('降幅','≥',query.drop,'%')
    if(query.keyword?.trim()) keyword=normalize(query.keyword)
    const missing=[...need].filter(role=>query[role]===undefined)
    if(missing.length) throw Error('请先选择'+missing.map(role=>labels[role]).join('、')+'对应的列。')
    return {start,end,need,tests,sort,group,keyword,duplicate,duplicateOnly,emptyOnly,top}
  }

  function analyze(input:WorkTable,instruction:string,query:WorkQuery,scope:AnalysisScope) {
    const p=plan(input,instruction,query,scope)
    const rows:number[]=[]
    const seen=new Map<string,number>()
    const blanks=new Map<number,number>()
    const duplicateKey=(row:string[])=>p.duplicate===undefined?'':p.duplicate===-1?
      JSON.stringify(row):row[p.duplicate].trim()
    for(const [index,row] of input.rows.entries()) {
      const no=input.sourceRows[index]
      if(no<p.start || no>p.end) continue
      rows.push(index)
      blanks.set(index,row.reduce((n,value)=>n+Number(!value.trim()),0))
      const key=duplicateKey(row)
      if(key) seen.set(key,(seen.get(key)??0)+1)
    }
    const duplicates=Array.from(seen.values()).filter(count=>count>1)
    const blanksCount=Array.from(blanks.values()).reduce((n,count)=>n+count,0)
    const unit=(n?:bigint):Measure|undefined=>n===undefined?undefined:{n,d:1n}
    function values(row:string[]):Record<Metric,Measure|undefined> {
      const raw=(role:Role)=>{
        const column=query[role]
        return column===undefined?undefined:data.decimal(row[column],role==='unitCost'?4:0)
      }
      const stock=raw('stock'),cost=raw('unitCost'),before=raw('previous'),now=raw('current')
      return {
        previous:unit(before),current:unit(now),stock:unit(stock),unitCost:unit(cost),
        amount:unit(stock===undefined || cost===undefined?undefined:stock*cost),
        drop:!before || now===undefined?undefined:{n:(before-now)*10000n,d:before},
      }
    }
    function accepts(value:Measure|undefined,test:Test) {
      if(!value) return false
      const d=value.n-test.limit*value.d
      return test.op==='>'?d>0n:test.op==='<'?d<0n:test.op==='≥'?d>=0n:test.op==='≤'?d<=0n:d===0n
    }
    const filtered=rows.flatMap(index=>{
      const row=input.rows[index]
      const duplicates=seen.get(duplicateKey(row))??0
      if(p.keyword && !row.some(cell=>normalize(cell).includes(p.keyword??'')) ||
        p.emptyOnly && !blanks.get(index) || p.duplicateOnly && duplicates<2) return []
      const metrics=values(row)
      if(!p.tests.every(test=>accepts(metrics[test.metric],test))) return []
      return [{index,metrics,duplicates}]
    })
    const rank=(a:Measure|undefined,b:Measure|undefined,ascending:boolean)=>{
      if(!a || !b) return a?-1:b?1:0
      const cmp=compare(a,b)
      return cmp===0n?0:(cmp>0n?1:-1)*(ascending?1:-1)
    }
    const sort=p.sort
    if(sort) filtered.sort((a,b)=>rank(a.metrics[sort.metric],b.metrics[sort.metric],sort.ascending))
    const picked=p.top===undefined?filtered:filtered.slice(0,p.top)
    if(sort && p.top!==undefined && picked.some(item=>!item.metrics[sort.metric]))
      throw Error('可排序的有效记录不足，请检查数值或减少所取条数。')
    if(!picked.length && rows.length && [...new Set(p.tests.map(test=>test.metric))].some(metric=>rows.every(i=>!values(input.rows[i])[metric])))
      throw Error('筛选列没有可用的数值，请核对列、金额精度与数量格式。')
    const selected:WorkTable={columns:input.columns,rows:picked.map(({index})=>input.rows[index]),
      sourceRows:picked.map(({index})=>input.sourceRows[index])}
    const {previous,current,stock,unitCost}=query
    const result=data.analyze(selected,{previous,current,stock,unitCost})
    const traces:string[]=[]
    const fields=roles.flatMap(role=>{
      const n=query[role]
      return n===undefined?[]:[labels[role]+'取第 '+(n+1)+' 列“'+input.columns[n]+'”']
    })
    const where=scope.source+' · '+(scope.document?'段落':'来源序号')+' '+p.start+' 至 '+p.end+'，共 '+rows.length+' 条'
    traces.push(where)
    if(fields.length) traces.push(fields.join('，'))
    const conditions=[...p.tests.map(t=>t.label),...p.keyword?['包含指定关键词']:[],
      ...p.emptyOnly?['只保留缺失项']:[],...p.duplicateOnly?['只保留重复项']:[]]
    if(conditions.length) traces.push(conditions.join('，'))
    if(sort) traces.push((p.group!==undefined?'分组和明细按':'按')+labels[sort.metric]+(sort.ascending?'升序':'降序')+
      (p.top!==undefined?'，取前 '+p.top+' 条':'' )+'，同值保持原序，缺失排末尾')
    if(stock!==undefined && unitCost!==undefined) traces.push('库存金额 = 库存 × 单位成本，按万分之一元精确合计')
    const status='匹配 '+filtered.length+' 条，展示 '+picked.length+' 条。'
    const check='范围内有 '+blanksCount+' 个空白格'+
      (p.duplicate!==undefined?'，'+(p.duplicate<0?'整行':'按第 '+(p.duplicate+1)+' 列')+'重复 '+duplicates.length+' 组，共 '+
        duplicates.reduce((n,c)=>n+c,0)+' 条（含首次）':'')+'。'
    const summary=[status,check,...result.summary.slice(2).map(line=>line.replace(/^筛选前/u,'展示记录中'))]
    for(const role of ['previous','current'] as const) {
      if(!p.need.has(role)) continue
      const known=picked.flatMap(item=>item.metrics[role]?.n??[])
      summary.push(labels[role]+'有效 '+known.length+' 条'+(known.length?'，合计 '+known.reduce((v,n)=>v+n,0n)+' 件。':'。'))
    }
    const relevant=new Set<Metric>(p.need)
    if(stock!==undefined && unitCost!==undefined) relevant.add('amount')
    if(previous!==undefined && current!==undefined) relevant.add('drop')
    const abnormal=rows.filter(index=>{
      const row=values(input.rows[index])
      return [...relevant].some(key=>!row[key])
    })
    if(abnormal.length) traces.push('核算前有 '+abnormal.length+' 条指标缺失、格式异常或上期为零。对应指标不参与筛选或合计。')
    const marked=p.duplicate!==undefined
    if(marked) result.columns.push('区间内同值条数')
    result.columns.push('空白格数')
    let amount=0n,priced=0
    for(const [i,{index,duplicates,metrics}] of picked.entries()) {
      const row=result.rows[i]
      if(row[0]!==String(input.sourceRows[index]) ||
        p.tests.some(t=>!accepts(metrics[t.metric],t))) throw Error('明细校验失败，请重新分析。')
      if(metrics.amount) {
        if(data.format(metrics.amount.n,4)!==row.at(-1)) throw Error('金额与原始列不符，请核对数据。')
        amount+=metrics.amount.n
        priced++
      }
      if(marked) row.push(String(duplicates))
      row.push(String(blanks.get(index)??0))
    }
    let groups:string[][]|undefined
    const grouping=p.group
    if(grouping!==undefined) {
      traces.push('按第 '+(grouping+1)+' 列“'+input.columns[grouping]+'”分组，保留缺失组及重复行')
      const keys:Metric[]=[]
      if(previous!==undefined) keys.push('previous')
      if(current!==undefined) keys.push('current')
      if(stock!==undefined) keys.push('stock')
      if(stock!==undefined && unitCost!==undefined) keys.push('amount')
      type Group={name:string;count:number;totals:Map<Metric,bigint>;known:Map<Metric,number>;sources:number[]}
      const byName=new Map<string,Group>()
      for(const {index,metrics} of picked) {
        const name=input.rows[index][grouping]
        let g=byName.get(name)
        if(!g) {
          g={name,count:0,totals:new Map(),known:new Map(),sources:[]}
          byName.set(name,g)
        }
        g.count++
        g.sources.push(input.sourceRows[index])
        for(const key of keys) {
          const metric=metrics[key]
          if(!metric) continue
          g.totals.set(key,(g.totals.get(key)??0n)+metric.n)
          g.known.set(key,(g.known.get(key)??0)+1)
        }
      }
      const all=[...byName.values()]
      if(sort) all.sort((a,b)=>rank(unit(a.totals.get(sort.metric)),unit(b.totals.get(sort.metric)),sort.ascending))
      if(all.reduce((n,g)=>n+g.count,0)!==picked.length ||
        all.reduce((n,g)=>n+(g.totals.get('amount')??0n),0n)!==amount ||
        all.reduce((n,g)=>n+(g.known.get('amount')??0),0)!==priced)
        throw Error('分组与明细不一致，请重新分析。')
      groups=[[input.columns[grouping],'条数',...keys.flatMap(key=>[labels[key]+(key==='amount'?'合计（元）':'合计'),labels[key]+'有效条数']),'来源序号'],
        ...all.map(g=>[g.name.trim()?g.name:'（空白）',String(g.count),...keys.flatMap(key=>{
          const value=g.totals.get(key)
          return [value===undefined?'未提供':key==='amount'?data.format(value,4):String(value),String(g.known.get(key)??0)]
        }),g.sources.length>1000?'详见对应明细':g.sources.join('、')])]
      summary.push('共 '+all.length+' 组，合计与明细核对一致。')
    }
    const sourceEvidence:AnalysisEvidence={rows:[['核对项目','本地结果'],...summary.map(line=>['分析结果',line]),
      ...traces.map(line=>['核算依据',line]),['缺失或异常序号',abnormal.length>1000?'超过 1000 条，请核对原表':abnormal.map(i=>input.sourceRows[i]).join('、')||'无']],
      groups,summary:traces}
    // 摘要只来自计数器，绝不拼接指令、来源、查找内容、表头、原始值、成本或库存。
    const brief='本地文件分析，共 '+rows.length+' 条，'+status+'范围内空白格 '+blanksCount+' 个。'+
      (marked?'重复 '+duplicates.length+' 组。':'')+(groups?'分组数 '+(groups.length-1)+'。':'')
    return {...result,summary,brief,evidence:sourceEvidence}
  }
  return {analyze}
}
