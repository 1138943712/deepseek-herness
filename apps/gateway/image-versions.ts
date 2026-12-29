import type { PoolClient } from 'pg'
import { Reason } from '../../packages/contracts/enums.ts'
import { isImageVersions, type ImageVersion } from '../../packages/contracts/image.ts'
import type { Candidate, ImageOrdinal } from './image-intent.ts'
import { Rejected, type Binding } from './store.ts'

// 以不可覆写的成品素材为节点，编辑时绑定的原素材为边。双向遍历可找回从旧版本另开的分支。
// 仅连接本人已归档成品（50/10）。同一上传的直接衍生图共享来源，上传本身没有成品版本号。
const family = `WITH RECURSIVE outputs AS (
    SELECT t.task_id,t.output_asset_id AS asset_id,t.reference_asset_id,t.execution_mode_code,
      t.session_key,t.auth_version,f.created_at,f.sha256,f.public_id
    FROM app.image_task t JOIN app.asset f ON (f.employee_id,f.asset_id)=(t.employee_id,t.output_asset_id)
    WHERE t.employee_id=$1 AND t.stage_code=50 AND t.result_code=10
  ), edges AS (
    SELECT asset_id AS origin, reference_asset_id AS destination FROM outputs WHERE reference_asset_id IS NOT NULL
    UNION ALL
    SELECT reference_asset_id,asset_id FROM outputs WHERE reference_asset_id IS NOT NULL
  ), related(asset_id) AS (
    SELECT asset_id FROM outputs WHERE task_id=$2
    UNION
    SELECT e.destination FROM related r JOIN edges e ON e.origin=r.asset_id
  ), versions AS (
    SELECT o.task_id,o.asset_id,o.reference_asset_id,o.execution_mode_code,o.session_key,
      o.auth_version,o.created_at,o.sha256,o.public_id,
      row_number() OVER (ORDER BY o.created_at,o.task_id)::integer AS version_no
    FROM outputs o JOIN related USING(asset_id)
  )`

/** GET /api/v1/image-tasks/{taskId}/versions。只读本人作品，可重复查询，每页 20 项。 */
export async function imageVersions(db: PoolClient, employee: string, taskId: string, cursor: string | null) {
  // 把游标行也取回，区分最后一页、越权和其他作品的游标，整页只用一个语句快照。
  const result = await db.query<Omit<ImageVersion,'createdAt'> & {createdAt:Date}>(family + `
    SELECT v.task_id AS "taskId",v.asset_id::text AS "assetId",v.public_id AS "publicId",
      v.version_no AS "versionNo",p.version_no AS "parentVersionNo",
      v.created_at AS "createdAt",v.execution_mode_code AS "executionModeCode"
    FROM versions v LEFT JOIN versions p ON p.asset_id=v.reference_asset_id
    WHERE $3::uuid IS NULL OR v.version_no <= (SELECT version_no FROM versions WHERE task_id=$3)
    ORDER BY v.version_no DESC LIMIT 22`, [employee,taskId,cursor])
  if (!result.rows.length) throw new Rejected(Reason.NotFound)
  const rows = result.rows.slice(cursor ? 1 : 0)
  const items = rows.slice(0,20).map(row => ({ ...row, createdAt: row.createdAt.toISOString() }))
  const page = { items, nextCursor: rows.length > 20 ? items[19].taskId : null }
  if (!isImageVersions(page)) throw new Rejected(Reason.Unavailable)
  return page
}

/** “第 N 张”按对话中的成品顺序，“第 N 版”按本会话最近作品的归档顺序。两者都不自动取其他会话的图。 */
export async function ordinalCandidates(db: PoolClient, who: Binding, session: string, ordinal: ImageOrdinal) {
  const scope = [who.employeeId,who.version,session]
  if (ordinal.unit === '张') {
    // 批量回执按原始顺序占位。某张尚未完成或失败时，不得把后续的成品前移成那张图。
    const result = await db.query<Candidate>(`
      SELECT t.output_asset_id::text AS "assetId",f.sha256,t.execution_mode_code AS mode
      FROM app.image_task t LEFT JOIN app.asset f ON (t.employee_id,t.output_asset_id)=(f.employee_id,f.asset_id)
      WHERE t.employee_id=$1 AND t.auth_version=$2 AND t.session_key=$3 AND
        ((t.stage_code=50 AND t.result_code=10) OR t.output_no>1 OR EXISTS (
          SELECT 1 FROM app.image_task sibling WHERE sibling.employee_id=t.employee_id AND sibling.session_key=t.session_key
            AND sibling.event_key=t.event_key AND sibling.output_no=2))
      ORDER BY t.created_at,t.output_no,t.task_id OFFSET $4 LIMIT 1`, [...scope,ordinal.index-1])
    if(!result.rows[0]?.assetId) return []
    return result.rows.map(row => ({...row,ordinal}))
  }
  const recent = await db.query<{task_id:string}>(`
    SELECT task_id FROM app.image_task
    WHERE employee_id=$1 AND auth_version=$2 AND session_key=$3 AND stage_code=50 AND result_code=10
    ORDER BY created_at DESC,task_id DESC LIMIT 1`,scope)
  if (!recent.rows.length) return []
  const result = await db.query<Candidate>(family + `
    SELECT asset_id::text AS "assetId",sha256,execution_mode_code AS mode FROM versions
    WHERE auth_version=$3 AND session_key=$4 AND version_no=$5`,
    [who.employeeId,recent.rows[0].task_id,who.version,session,ordinal.index])
  return result.rows.map(row => ({...row,ordinal}))
}
