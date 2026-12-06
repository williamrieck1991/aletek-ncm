-- Aletek Non-Conformance Management – cloud sync. Run once in Supabase: SQL Editor → New query → paste → Run.
-- Safe to run again (idempotent). Sits alongside the Compliance app's sync_state table and 'sync' bucket in the
-- same project without touching them: its own table (ncr_sync_state), bucket (ncr-sync) and policy names.
-- Row-level security: each signed-in user sees only their own row and their own folder.

create table if not exists public.ncr_sync_state (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  version    bigint not null,
  updated_at timestamptz not null default now(),
  device     text,
  db_path    text not null
);
alter table public.ncr_sync_state enable row level security;
-- Signed-in users only, never anon.
revoke all on public.ncr_sync_state from anon;
grant select, insert, update on public.ncr_sync_state to authenticated;

drop policy if exists "ncr_sync_state own select" on public.ncr_sync_state;
drop policy if exists "ncr_sync_state own insert" on public.ncr_sync_state;
drop policy if exists "ncr_sync_state own update" on public.ncr_sync_state;
create policy "ncr_sync_state own select" on public.ncr_sync_state for select to authenticated using (auth.uid() = user_id);
create policy "ncr_sync_state own insert" on public.ncr_sync_state for insert to authenticated with check (auth.uid() = user_id);
create policy "ncr_sync_state own update" on public.ncr_sync_state for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Private bucket: <user id>/db/<version>.sqlite.gz and <user id>/files/<photo key>. 50 MB per file.
insert into storage.buckets (id, name, public, file_size_limit)
values ('ncr-sync', 'ncr-sync', false, 52428800)
on conflict (id) do update set public = false;

drop policy if exists "ncr-sync files own read"   on storage.objects;
drop policy if exists "ncr-sync files own insert" on storage.objects;
drop policy if exists "ncr-sync files own update" on storage.objects;
drop policy if exists "ncr-sync files own delete" on storage.objects;
create policy "ncr-sync files own read"   on storage.objects for select to authenticated using (bucket_id = 'ncr-sync' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "ncr-sync files own insert" on storage.objects for insert to authenticated with check (bucket_id = 'ncr-sync' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "ncr-sync files own update" on storage.objects for update to authenticated using (bucket_id = 'ncr-sync' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "ncr-sync files own delete" on storage.objects for delete to authenticated using (bucket_id = 'ncr-sync' and (storage.foldername(name))[1] = auth.uid()::text);

-- Check (optional): should list the table with RLS on, and the bucket as private.
-- select relname, relrowsecurity from pg_class where relname = 'ncr_sync_state';
-- select id, public from storage.buckets where id = 'ncr-sync';
