-- Finished imports, written by the import service (importer/src/service.mjs)
-- with the service-role key. Run once in the Supabase SQL editor.

create table if not exists public.imports (
  id            text primary key,          -- the service's job id
  url           text not null,             -- the site that was imported
  requested_by  text,                      -- the auth user id portable-web sent as "by"
  site          jsonb not null,            -- Portable's site.json, look included
  media_base    text not null,             -- prefix for site.json's media/<file> paths
  cost_usd      numeric(10, 4),
  seconds       integer,
  created_at    timestamptz not null default now()
);

alter table public.imports enable row level security;

-- A signed-in artist reads only the imports they asked for.
create policy "read own imports" on public.imports
  for select to authenticated
  using (requested_by = auth.uid()::text);

-- Pictures are public: they end up on the artist's published site anyway.
insert into storage.buckets (id, name, public)
values ('imports', 'imports', true)
on conflict (id) do nothing;
