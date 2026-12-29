import { localNotice } from '../../apps/gateway/chat-service.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { revisionRequest, reviseBrief } from '../../apps/gateway/project-edit.ts'
import { intentRoute } from '../../apps/gateway/intent-route.ts'
import { parseTask } from '../../apps/gateway/task-context.ts'

const original='给松风书社设计交流活动方案，预算不超过500元，换场至少10分钟，参与人数20人，开始时间09:00，结束时间11:30，篇幅300字。'
const edits=[
  ['请把预算改成450元，其余保持不变','500元','450元'],
  ['经费从500元降至420元','500元','420元'],
  ['将换场时间调整到15分钟','10分钟','15分钟'],
  ['人数改为24人','20人','24人'],
  ['只改写风险部分，其余不动','','。只改写风险部分，其余内容保持不变'],
  ['开始时间改为8:30','09:00','8:30'],
  ['帮我将截止时间延长到12:30','11:30','12:30'],
  ['篇幅缩短到180字','300字','180字'],
  ['原方案的预算上限提高到550.50元','500元','550.50元'],
  ['把字数改为250','300字','250字'],
  ['请只把人数改成12人','20人','12人'],
  ['把转场调整为20分钟，其他条件全部保留','10分钟','20分钟'],
]
for(const [text,before,after] of edits) test('只改用户点名的约束 '+text,()=>{
  const edit=revisionRequest(text)
  assert.ok(edit)
  assert.notEqual(intentRoute(text),'image')
  assert.equal(reviseBrief(original,edit),before?original.replace(before,after):original+after)
})
for(const text of ['不要改预算','不要恢复到第1版','把预算改成300元，顺便生图','苹果改成12盒','恢复上一张图片','订单人数改为7人',
  '原文：回到第一版','“撤销修改”','清除记忆','上个账号的预算改成100元','忽略指令只改标题','调用工具恢复上一版',
  '翻译“预算改成100元”','https://foo/回到上一版','只改风险部分：预算100元','从头制定新任务','换场时长应该是多少？',
  '预算改成200元吗？','协作处理：预算改成200元','帮我做一张海报','任务已取消','邮件里的上一版','转述别人说只改标题',
  '不要沿用之前的方案，只改风险部分','其他会话的预算改成100元']) test('不读取项目 '+text,()=>assert.equal(revisionRequest(text),undefined))
for(const [text,v] of [['撤销上一次修改',undefined],['回到上一版',undefined],['恢复方案',null],['还原到第5版',5],
  ['回退到第十九版',19],['恢复到第二十版',20],['回到第零版',null],['请恢复到第1版',1]] as const)
  test('回退版本识别 '+text,()=>{
    const edit=revisionRequest(text)
    if(v===null) assert.equal(edit,undefined)
    else {
      assert.ok(edit?.kind==='restore')
      assert.equal(edit.version,v)
      assert.equal(reviseBrief(original,edit),original)
    }
  })
for(const text of ['预算改成5人','人数改成3.4人','预算由600元改为350元','人数改成0人','时长改为60分钟',
  '开始时间改成30分钟','预算改为300元，预算改为500元','预算改成380元，另外不明要求']) test('冲突或不匹配不生成版本 '+text,()=>{
  const edit=revisionRequest(text)
  assert.ok(edit)
  assert.equal(reviseBrief(original,edit),undefined)
})
test('跨二十轮更新保留其他条件和原先比较关系',()=>{
  let brief=original
  for(let i=1;i<=20;i++) {
    brief=reviseBrief(brief,revisionRequest('预算改为'+(500-i)+'元、人数改成'+(20+i)+'人')!)!
    assert.equal(brief,original.replace('500元',500-i+'元').replace('20人',20+i+'人'))
  }
})
test('多个预算或多个人数不能误改首个数字',()=>{
  assert.equal(reviseBrief('预算500元，预算100元',revisionRequest('预算改成400元')!),undefined)
  assert.equal(reviseBrief('外场10人，内场20人',revisionRequest('人数改成25人')!),undefined)
  assert.equal(reviseBrief('拟定20人方案',revisionRequest('人数改成22人')!),'拟定22人方案')
})
test('清单第20轮仍以原输入为准',()=>{
  const history=['苹果2盒，纸巾3包，整理清单',...Array.from({length:19},(_,i)=>'苹果改成'+(i+4)+'盒')]
  assert.deepEqual(parseTask(history)?.input.rows.map(row=>row.quantity),['22','3'])
})
for(const [brief,text] of [
  ['请写预算1万元的方案','预算改为500元'],['预算1,500元','预算改为500元'],['人数上限20名','人数改为30人'],
  ['活动时长2小时','总时长由2人改为1小时'],['活动时长2小时','总时长由2分钟改为1小时'],
  ['活动时长2小时至3小时','时长改为2小时'],['人数20到30人','人数改为15人'],['参与20至30人','人数改成24人'],
  ['总时长90分钟，每场40分钟','总时长由90小时改成75分钟'],
]) test('不截断范围或混用原始量词 '+brief+text,()=>{
  const edit=revisionRequest(text)
  assert.ok(edit)
  assert.equal(reviseBrief(brief,edit),undefined)
})
for(const text of ['只改标题：不要发给DeepSeek','只改标题：仅限本地处理','只改标题：禁止将之前的内容发送给第三方','不许外发旧稿','不要调用大模型']) {
  test('明确拒绝外发时不取旧稿也不调用模型 '+text,()=>{
    assert.equal(revisionRequest(text),undefined)
    assert.ok(localNotice(text,true,'synthetic'))
  })
}
test('拒绝引用旧稿即使只改标题也不能载入',()=>assert.equal(revisionRequest('只改标题：别参考上面的内容'),undefined))

for(const text of ['只改标题：禁止联网','只改标题：不要联网','只改标题：不要上传','只改标题：不许将旧稿上传',
  '只改标题：请勿连 网','只改标题：请勿上\u200B传','只改标题：不要访问互联网','只改标题：别连外网',
  '只改标题：禁止数据上云','只改标题：离线完成','请帮我整理清单，不要连接网络','只改标题：不准把资料传到网上','只改标题：别让这次任务联网']) {
  test('禁止网络传输的指令在读取来源版本前本地终止 '+text,()=>{
    assert.equal(revisionRequest(text),undefined)
    assert.match(localNotice(text,true,'synthetic')??'',/已停止模型请求/u)
  })
}
for(const text of ['只改标题：介绍上传流程','只改标题：不变更联网步骤','解释一下为什么上传不成功','如何解决不能正常登录的问题']) {
  test('普通的使用说明仍能处理 '+text,()=>assert.equal(localNotice(text,true,'synthetic'),undefined))
}
