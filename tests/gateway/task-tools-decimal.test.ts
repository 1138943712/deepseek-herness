import assert from 'node:assert/strict'
import test from 'node:test'
import { amount, calculate, decimal, ratio, TaskIssue } from '../../apps/gateway/task-data-decimal.ts'
import { runTaskTool } from '../../apps/gateway/task-tools.ts'
import { validateTaskAnswer } from '../../apps/gateway/task-validation.ts'

// 每组都核对算术核心、工具回执与最终答复，隔离二次舍入、负数符号及展示精度。
for(const [expression,value,rounded=false] of [
  ['0.1 + 0.2','0.3'],
  ['-0.1 - 0.2','-0.3'],
  ['2 + 8 * 3 - 1','25'],
  ['(2+8)×(3-1)','20'],
  ['-(-5+2)÷3','1'],
  ['4/-2','-2'],
  ['5 * (+7.00)','35'],
  ['(12.50 - 2.50) * 20%','2'],
  ['150×(1+13%)','169.5'],
  ['9007199254740993+1','9007199254740994'],
  ['999999999999999999.99999999+0.00000001','1000000000000000000'],
  ['0.00000001×2','0.00000002'],
  ['-0*100','0'],
  ['10/4/2','1.25'],
  ['1÷3×3','1'],
  ['(1/3+1/6)*2','1'],
  ['1/3','0.33333333',true],
  ['2/3','0.66666667',true],
  ['-1/3','-0.33333333',true],
  ['0.00000001/2','0.00000001',true],
  ['-0.00000001/2','-0.00000001',true],
  ['-0.00000001/4','0',true],
] as const) test('四则计算与重算一致 '+expression,()=>{
  const input={rows:[],expression}
  const result={value,rounded}
  assert.deepEqual(calculate(expression),result)
  assert.deepEqual(runTaskTool('calculate',input,expression),result)
  assert.deepEqual(runTaskTool('validate_result',input,expression),result)
  assert.deepEqual(validateTaskAnswer(expression,input,'999999'),{
    answer:(rounded?'约 ':'')+value,corrected:true,verified:true,
  })
})

for(const [caseName,expression] of [
  ['除数为零','123/0'],
  ['复杂分母为零','4/(3-3)'],
  ['缺失右括号','1+(2+3'],
  ['多余右括号','1+2)'],
  ['缺失操作数','1+'],
  ['相邻数字','1 2'],
  ['省略乘号','2(3+1)'],
  ['重复百分号','30%%'],
  ['空表达式',''],
  ['不识别科学计数','1e6+3'],
  ['不执行函数','Math.random()'],
  ['不执行语句','1+1;process.exit()'],
  ['不拼接变量','1+employeeId'],
  ['不转换十六进制','0xff+2'],
  ['不支持幂符号','2**3'],
  ['不支持超精度小数','1+0.000000001'],
  ['限制单个数位数','9'.repeat(19)+'+1'],
  ['限制输入长度','1+'.repeat(128)+'1'],
  ['限制括号层数','('.repeat(25)+'1'+')'.repeat(25)],
]) test('计算失败不回显原始数据或模型答案 '+caseName,()=>{
  assert.throws(()=>calculate(expression),TaskIssue)
  const invalid=validateTaskAnswer(expression,{rows:[],expression},'错误内容')
  assert.equal(invalid.verified,false)
  assert.equal(invalid.corrected,false)
  assert.doesNotMatch(invalid.answer,/错误内容|employeeId|process|Math/u)
})

test('固定精度的内部值无需经过浮点转换',()=>{
  assert.equal(amount('-0.00000001'),-1n)
  assert.equal(decimal(amount('0012.34000')),'12.34')
  assert.equal(decimal(-120_000_000n),'-1.2')
  assert.deepEqual(ratio(-100n,-3n),{value:'33.33333333',rounded:true})
  assert.throws(()=>ratio(1n,0n),TaskIssue)
})

test('没有可验证结果时工具要求澄清，不能把错误当零',()=>{
  const input={rows:[],expression:'42÷0'}
  assert.deepEqual(runTaskTool('calculate',input,'请计算'),{clarify:'除数不能为零，请核对原始算式。'})
  assert.equal(validateTaskAnswer('请计算',input,'0').verified,false)
})
