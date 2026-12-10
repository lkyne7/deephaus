-- Feedback: bug reports, feature requests and general feedback people send
-- the Dekki team, and the public Ideas list they can vote on.
--
-- What someone sends is private to them and the team. A feature request
-- reaches other people only when an admin publishes it as an idea, which is a
-- separate row in the team's own words. Several requests can point at one
-- idea, and the idea outlives the accounts that asked for it.
--
-- All of it goes through the server. The tables have no policies, so the app's
-- own keys can't read or write them.

create table if not exists public.feature_ideas (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  description text check (description is null or char_length(description) <= 2000),
  status text not null default 'open'
    check (status in ('open', 'planned', 'in_progress', 'done', 'closed')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.feature_votes (
  idea_id uuid not null references public.feature_ideas(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (idea_id, user_id)
);
create index if not exists idx_feature_votes_user on public.feature_votes(user_id);

-- The sender's app makes the id, so sending again after a dropped connection
-- can't file the same report twice.
create table if not exists public.feedback_items (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('bug', 'feature', 'feedback')),
  message text not null check (char_length(message) between 1 and 4000),
  status text not null default 'open'
    check (status in ('open', 'planned', 'in_progress', 'done', 'closed')),
  reply text check (reply is null or char_length(reply) <= 4000),
  replied_at timestamptz,
  idea_id uuid references public.feature_ideas(id) on delete set null,
  surface text not null default 'web' check (surface in ('web', 'desktop', 'ios', 'android')),
  -- The screen they were on, app version and device. Never card content.
  context jsonb not null default '{}'::jsonb,
  -- Paths in the feedback-media bucket, under the sender's own folder.
  screenshots text[] not null default '{}' check (cardinality(screenshots) <= 3),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_feedback_items_user on public.feedback_items(user_id, created_at desc);
create index if not exists idx_feedback_items_status on public.feedback_items(status, created_at desc);
create index if not exists idx_feedback_items_idea on public.feedback_items(idea_id) where idea_id is not null;

alter table public.feature_ideas enable row level security;
alter table public.feature_votes enable row level security;
alter table public.feedback_items enable row level security;
revoke all on public.feature_ideas, public.feature_votes, public.feedback_items from anon, authenticated;
grant all on public.feature_ideas, public.feature_votes, public.feedback_items to service_role;

-- Screenshots. Private, with no storage policies: the server uploads them and
-- hands out short-lived links to the sender and the team.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('feedback-media', 'feedback-media', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- The inbox tells people about a reply or a change of status.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'suggestion_received', 'suggestion_accepted', 'suggestion_rejected', 'changes_requested',
  'deck_updated', 'member_invited', 'member_joined', 'mention', 'discussion_reply',
  'feedback_update'
));

-- The admin log covers the new actions.
alter table public.admin_actions drop constraint if exists admin_actions_action_check;
alter table public.admin_actions add constraint admin_actions_action_check check (action in (
  'delete_user', 'verify_deck', 'unverify_deck', 'remove_deck',
  'update_feedback', 'publish_idea', 'update_idea', 'delete_idea'
));
alter table public.admin_actions drop constraint if exists admin_actions_target_type_check;
alter table public.admin_actions add constraint admin_actions_target_type_check
  check (target_type in ('user', 'deck', 'feedback', 'idea'));
