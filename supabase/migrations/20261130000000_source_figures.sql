-- source_figures: what the figure finder learned about each picture in a
-- source document. One free OCR pass per picture decides whether it looks like
-- a labelled diagram (several short callouts over a drawing), so the source
-- reader can suggest image occlusion cards for it. Rows are written once per
-- picture and never feed card generation.

create table if not exists public.source_figures (
  source_id uuid not null references public.sources(id) on delete cascade,
  image_url text not null,
  -- Label-like regions the OCR heuristic found.
  labels int not null default 0,
  -- Readable words in all.
  words int not null default 0,
  -- Share of the picture drawn outside its text, 0–1.
  drawing real not null default 0,
  is_diagram boolean not null default false,
  -- A few label texts, for the badge's tooltip.
  sample text[] not null default '{}',
  -- Set when the picture could not be read; the finder does not retry it.
  error text,
  scanned_at timestamptz not null default now(),
  primary key (source_id, image_url)
);

create index if not exists idx_source_figures_diagrams
  on public.source_figures(source_id) where is_diagram;

alter table public.source_figures enable row level security;

create policy "Users manage source figures via project"
  on public.source_figures for all
  using (
    exists (
      select 1 from public.sources s
      join public.projects p on p.id = s.project_id
      where s.id = source_figures.source_id and p.user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1 from public.sources s
      join public.projects p on p.id = s.project_id
      where s.id = source_figures.source_id and p.user_id = (select auth.uid())
    )
  );

create trigger prevent_deleted_account_writes
  before insert or update on public.source_figures
  for each row execute function private.prevent_deleted_account_writes();
