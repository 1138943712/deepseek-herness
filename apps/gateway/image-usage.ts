import type {PoolClient} from 'pg'
import {aspectOf} from '../../packages/contracts/image-options.ts'
import {ImageEngine} from '../../packages/contracts/image-engine.ts'
import {Reason} from '../../packages/contracts/enums.ts'
import {Rejected} from './store.ts'

/** 服务商用量按提交日统计。本地任务按登记日单列，不与提交、费用或模型用量相加。 */
export async function imageUsage(db:PoolClient,employee:string,period:string|null) {
  if(!period || !['10','20','30'].includes(period)) throw new Rejected(Reason.InvalidField)
  const {rows:[data]}=await db.query(`WITH local_day AS (
    SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today
  ), bounds AS (
    SELECT CASE $2::int WHEN 10 THEN today WHEN 20 THEN date_trunc('month',today)::date ELSE '-infinity'::date END AS first,
      today+1 AS last FROM local_day
  ), images AS (
    SELECT count(*)::int AS attempts,count(*) FILTER (WHERE t.result_code=10)::int AS successes,
      coalesce(sum((a.usage_data->>'credits')::bigint),0)::float8 AS credits,
      count(*) FILTER (WHERE a.usage_data->>'credits' IS NULL)::int AS "unknownCredits",
      coalesce(sum(a.cost),0)::text AS "costCny",count(*) FILTER (WHERE a.cost IS NULL)::int AS "unknownCost"
    FROM app.image_attempt a JOIN app.image_task t USING(employee_id,task_id) CROSS JOIN bounds b
    WHERE a.employee_id=$1 AND t.execution_mode_code=20 AND t.engine_code=$3
      AND a.business_date>=b.first AND a.business_date<b.last
  ), edits AS (
    SELECT count(*)::int AS "localTasks",count(*) FILTER (WHERE t.result_code=10)::int AS "localSuccesses"
    FROM app.image_task t CROSS JOIN bounds b WHERE t.employee_id=$1 AND t.engine_code=$4
      AND t.created_at>=b.first::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND t.created_at<b.last::timestamp AT TIME ZONE 'Asia/Shanghai'
  ), model AS (
    SELECT count(*)::int AS "modelCalls",coalesce(sum(c.input_tokens),0)::float8 AS "inputTokens",
      coalesce(sum(c.output_tokens),0)::float8 AS "outputTokens"
    FROM app.chat_usage c CROSS JOIN bounds b WHERE c.employee_id=$1
      AND c.created_at>=b.first::timestamp AT TIME ZONE 'Asia/Shanghai'
      AND c.created_at<b.last::timestamp AT TIME ZONE 'Asia/Shanghai'
  ) SELECT $2::int AS "periodCode",images.*,edits.*,model.* FROM images CROSS JOIN edits CROSS JOIN model`,
    [employee,period,ImageEngine.Provider,ImageEngine.Local])
  return data
}

/** 仅返回质检结论和原单计量。不给浏览器原文、模型回执、外部编号或签名链接。 */
export async function imageReview(db:PoolClient,employee:string,task:string) {
  const {rows:[item]}=await db.query(`SELECT q.status_code AS "statusCode",q.summary,t.aspect_ratio_code,t.engine_code,
    f.width,f.height,
    (a.usage_data->>'credits')::float8 AS credits,a.cost::text AS "costCny"
    FROM app.image_task t LEFT JOIN app.image_quality q USING(employee_id,task_id)
    LEFT JOIN app.image_attempt a USING(employee_id,task_id)
    LEFT JOIN app.asset f ON f.employee_id=t.employee_id AND f.asset_id=t.output_asset_id
    WHERE t.employee_id=$1 AND t.task_id=$2`,[employee,task])
  if(!item) throw new Rejected(Reason.NotFound)
  const {aspect_ratio_code,engine_code,width,height,...review}=item
  const ratio=aspectOf(aspect_ratio_code)
  // 本地只有生图费用确定为零，对话和质检的模型用量仍由各自链路计量。
  if(engine_code===ImageEngine.Local)
    return {...review,ratio,engineCode:engine_code,width,height,credits:0,costCny:'0'}
  return {...review,ratio}
}
