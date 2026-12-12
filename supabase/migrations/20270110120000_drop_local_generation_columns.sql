-- Own-plan generation through the desktop app (20261106120000) was removed on
-- 2026-12-07. Nothing reads or writes these columns any more, and no row holds
-- a value in them on staging or production. Dropping a column also drops its
-- check constraint (generation_jobs_local_engine_check).
alter table public.generation_jobs
  drop column if exists local_engine,
  drop column if exists local_scope;
