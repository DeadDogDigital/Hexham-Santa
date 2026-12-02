-- Administrator activity history for Hexham Santa.
-- This migration is additive. It does not alter bookings, ticketing, email delivery or session data.

create table if not exists public.santa_admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  event_type text not null,
  entity_type text,
  entity_id uuid,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists santa_admin_audit_log_created_at_idx
  on public.santa_admin_audit_log (created_at desc);
create index if not exists santa_admin_audit_log_actor_created_idx
  on public.santa_admin_audit_log (actor_id, created_at desc);

alter table public.santa_admin_audit_log enable row level security;
grant select, insert on public.santa_admin_audit_log to authenticated;

drop policy if exists "Santa admins can read activity log" on public.santa_admin_audit_log;
create policy "Santa admins can read activity log"
  on public.santa_admin_audit_log for select to authenticated
  using (public.is_santa_admin());

drop policy if exists "Santa admins can record own session activity" on public.santa_admin_audit_log;
create policy "Santa admins can record own session activity"
  on public.santa_admin_audit_log for insert to authenticated
  with check (
    public.is_santa_admin()
    and actor_id = auth.uid()
    and event_type in ('login', 'logout')
  );

create or replace function public.set_santa_audit_actor_email()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
begin
  if new.actor_id is not null then
    select u.email into new.actor_email
    from auth.users u
    where u.id = new.actor_id;
  end if;
  return new;
end;
$$;

drop trigger if exists set_santa_audit_actor_email on public.santa_admin_audit_log;
create trigger set_santa_audit_actor_email
before insert on public.santa_admin_audit_log
for each row execute function public.set_santa_audit_actor_email();

create or replace function public.capture_santa_admin_audit()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_row jsonb;
  v_old jsonb;
  v_actor uuid;
  v_entity_id uuid;
  v_actor_email text;
  v_event_type text;
  v_summary text;
  v_changed text[] := array[]::text[];
  v_key text;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  if tg_op = 'UPDATE' then
    v_old := to_jsonb(old);
    select coalesce(array_agg(coalesce(n.key, o.key) order by coalesce(n.key, o.key)), array[]::text[])
      into v_changed
    from jsonb_each(v_row) n
    full join jsonb_each(v_old) o on n.key = o.key
    where n.value is distinct from o.value
      and coalesce(n.key, o.key) not in ('created_at', 'updated_at');
  end if;

  v_actor := auth.uid();
  if v_actor is null then
    foreach v_key in array array['actor_id', 'initiated_by', 'created_by', 'approved_by'] loop
      if nullif(v_row->>v_key, '') is not null then
        v_actor := (v_row->>v_key)::uuid;
        exit;
      end if;
    end loop;
  end if;

  if nullif(v_row->>'id', '') is not null then
    v_entity_id := (v_row->>'id')::uuid;
  elsif nullif(v_row->>'user_id', '') is not null then
    v_entity_id := (v_row->>'user_id')::uuid;
  end if;

  select u.email into v_actor_email from auth.users u where u.id = v_actor;

  case tg_table_name
    when 'santa_bookings' then
      v_event_type := 'booking_' || lower(tg_op);
      v_summary := case tg_op when 'INSERT' then 'Booking created' when 'UPDATE' then 'Booking updated' else 'Booking deleted' end;
    when 'santa_children' then
      v_event_type := 'child_' || lower(tg_op);
      v_summary := case tg_op when 'INSERT' then 'Child details added' when 'UPDATE' then 'Child details updated' else 'Child details deleted' end;
    when 'santa_admins' then
      v_event_type := 'admin_access_' || lower(tg_op);
      v_summary := case tg_op when 'INSERT' then 'Administrator access granted' when 'UPDATE' then 'Administrator access changed' else 'Administrator access removed' end;
    when 'santa_email_approvals' then
      v_event_type := 'email_approval_' || lower(tg_op);
      v_summary := 'Email approval record changed';
    when 'santa_email_approval_events' then
      v_event_type := 'email_approval_action';
      v_summary := 'Email approval action: ' || coalesce(v_row->>'action', 'recorded');
    when 'santa_email_send_log' then
      v_event_type := 'email_send_activity';
      v_summary := 'Email send status: ' || coalesce(v_row->>'status', 'recorded');
    when 'santa_email_batches' then
      v_event_type := 'email_batch_' || lower(tg_op);
      v_summary := 'Email batch changed';
    when 'santa_box_office_attempts' then
      v_event_type := 'box_office_' || lower(tg_op);
      v_summary := 'Box Office booking attempt changed';
    else
      v_event_type := lower(tg_table_name) || '_' || lower(tg_op);
      v_summary := 'Administrator data changed';
  end case;

  insert into public.santa_admin_audit_log
    (actor_id, actor_email, event_type, entity_type, entity_id, summary, metadata)
  values
    (v_actor, v_actor_email, v_event_type, tg_table_name, v_entity_id, v_summary,
     jsonb_build_object(
       'operation', tg_op,
       'changed_fields', to_jsonb(v_changed),
       'status', v_row->>'status',
       'action', v_row->>'action'
     ));

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
  v_trigger text;
begin
  foreach v_table in array array[
    'santa_bookings',
    'santa_children',
    'santa_admins',
    'santa_email_approvals',
    'santa_email_approval_events',
    'santa_email_send_log',
    'santa_email_batches',
    'santa_box_office_attempts'
  ] loop
    if to_regclass('public.' || v_table) is not null then
      v_trigger := 'audit_' || v_table || '_changes';
      execute format('drop trigger if exists %I on public.%I', v_trigger, v_table);
      execute format(
        'create trigger %I after insert or update or delete on public.%I for each row execute function public.capture_santa_admin_audit()',
        v_trigger, v_table
      );
    end if;
  end loop;
end;
$$;

comment on table public.santa_admin_audit_log is
  'Append-only audit history of Santa administrator sessions and operational changes. Sensitive record values are not copied into metadata.';
