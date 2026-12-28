create table if not exists public.santa_marketing_contacts (
 email text primary key,
 consent_source text not null default 'ticket_tailor_marketing_consent_export',
 imported_at timestamptz not null default now(),
 suppressed_at timestamptz
);
create table if not exists public.santa_marketing_campaigns (
 id uuid primary key default gen_random_uuid(),
 name text not null,
 subject text not null,
 preheader text not null default '',
 body_html text not null,
 status text not null default 'draft' check (status in ('draft','ready','sending','paused','completed')),
 created_by uuid references auth.users(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create table if not exists public.santa_marketing_campaign_recipients (
 id uuid primary key default gen_random_uuid(),
 campaign_id uuid not null references public.santa_marketing_campaigns(id) on delete cascade,
 booking_id uuid not null references public.santa_bookings(id),
 recipient_email text not null,
 recipient_name text not null default '',
 booklet_token text not null,
 status text not null default 'queued' check (status in ('queued','sending','sent','failed','skipped')),
 provider_message_id text,
 error_message text,
 sent_at timestamptz,
 created_at timestamptz not null default now(),
 unique(campaign_id, booking_id)
);
create index if not exists santa_marketing_campaign_recipients_queue_idx on public.santa_marketing_campaign_recipients(campaign_id,status,created_at);
alter table public.santa_marketing_contacts enable row level security;
alter table public.santa_marketing_campaigns enable row level security;
alter table public.santa_marketing_campaign_recipients enable row level security;
drop policy if exists "Santa admins manage marketing contacts" on public.santa_marketing_contacts;
create policy "Santa admins manage marketing contacts" on public.santa_marketing_contacts for all to authenticated using (exists(select 1 from public.santa_admins a where a.user_id=auth.uid())) with check (exists(select 1 from public.santa_admins a where a.user_id=auth.uid()));
drop policy if exists "Santa admins manage marketing campaigns" on public.santa_marketing_campaigns;
create policy "Santa admins manage marketing campaigns" on public.santa_marketing_campaigns for all to authenticated using (exists(select 1 from public.santa_admins a where a.user_id=auth.uid())) with check (exists(select 1 from public.santa_admins a where a.user_id=auth.uid()));
drop policy if exists "Santa admins manage marketing campaign recipients" on public.santa_marketing_campaign_recipients;
create policy "Santa admins manage marketing campaign recipients" on public.santa_marketing_campaign_recipients for all to authenticated using (exists(select 1 from public.santa_admins a where a.user_id=auth.uid())) with check (exists(select 1 from public.santa_admins a where a.user_id=auth.uid()));
