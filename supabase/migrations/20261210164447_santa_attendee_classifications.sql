-- Shared attendee classifications for Hexham Santa admin print sheets.
-- This table is separate from booking and child records. It stores only review decisions.
create table public.santa_attendee_classifications (
  child_id uuid primary key references public.santa_children(id) on delete cascade,
  classification text not null check (classification in ('adult', 'child')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz not null default now()
);

alter table public.santa_attendee_classifications enable row level security;

grant select, insert, update on public.santa_attendee_classifications to authenticated;

create policy "Santa admins can read attendee classifications"
on public.santa_attendee_classifications
for select
to authenticated
using (public.is_santa_admin());

create policy "Santa admins can add attendee classifications"
on public.santa_attendee_classifications
for insert
to authenticated
with check (public.is_santa_admin());

create policy "Santa admins can update attendee classifications"
on public.santa_attendee_classifications
for update
to authenticated
using (public.is_santa_admin())
with check (public.is_santa_admin());

comment on table public.santa_attendee_classifications is
'Shared admin review decisions for attendee classification. Does not modify booking or child records.';
