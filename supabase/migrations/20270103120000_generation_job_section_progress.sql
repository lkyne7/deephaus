-- A card run reports how many sections it set out to write and how many are
-- written, so the apps can say how long is left from real counts instead of
-- guessing from the percentage (packages/shared/src/task-eta.ts). Null on runs
-- that write no sections one by one, and on jobs from before this.
alter table public.generation_jobs
  add column if not exists sections_total integer,
  add column if not exists sections_done integer;

comment on column public.generation_jobs.sections_total is
  'Source sections this run set out to write; null when not counted.';
comment on column public.generation_jobs.sections_done is
  'Sections of sections_total written so far.';
