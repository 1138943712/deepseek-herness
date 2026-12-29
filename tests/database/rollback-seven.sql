-- 在隔离演练中退回 v23，供各历史迁移分别验证，允许重复执行和中断后继续。
SELECT max(version_no)>=27 AS with_limits,max(version_no)>=25 AS with_project,max(version_no)>=26 AS with_budget FROM app.schema_migration \gset
\if :with_limits
    \ir ../../db/rollback-limits.sql
\endif
\if :with_budget
    \ir ../../db/rollback-budget.sql
\endif
\if :with_project
    \ir ../../db/rollback-project.sql
\endif
\ir ../../db/rollback-connectors.sql
