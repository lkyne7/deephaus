-- A card run records the sections it set out to write and has not written
-- yet: it was stopped, reached the usage limit, lost its server, or the model
-- failed on some. A later run can then carry on over exactly those sections
-- (apps/web/src/lib/jobs/continue-run.ts). Null once the run wrote everything
-- or was continued.
alter table public.generation_jobs
  add column if not exists unfinished_chunks integer[];

comment on column public.generation_jobs.unfinished_chunks is
  'Indices of the source sections this run left unwritten; null when none, or once a later run continued it.';
