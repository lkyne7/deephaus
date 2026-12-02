-- Reuse a finished PDF extraction when the same person adds the same file again.
--
-- The worker records the SHA-256 of the bytes it downloaded. When a new job's
-- file matches a finished job of the same owner (same extractor version), the
-- worker copies that job's pages and images instead of running OCR again, and
-- the browser can skip the upload by asking for a copy of the stored file.
-- Matches never cross accounts.
alter table public.source_extraction_jobs
  add column if not exists file_sha256 text
    check (file_sha256 is null or file_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists reused_from_job_id uuid
    references public.source_extraction_jobs (id) on delete set null;

create index if not exists source_extraction_jobs_ready_sha256_idx
  on public.source_extraction_jobs (file_sha256)
  where status = 'ready' and file_sha256 is not null;
