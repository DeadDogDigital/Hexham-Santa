-- Distinguish child attendees from accompanying adults without deleting ticket records.
alter table public.santa_children
  add column if not exists attendee_type text not null default 'child',
  add column if not exists attendee_type_source text not null default 'legacy',
  add column if not exists ticket_tailor_ticket_type_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'santa_children_attendee_type_check'
      and conrelid = 'public.santa_children'::regclass
  ) then
    alter table public.santa_children
      add constraint santa_children_attendee_type_check
      check (attendee_type in ('child', 'adult'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'santa_children_attendee_type_source_check'
      and conrelid = 'public.santa_children'::regclass
  ) then
    alter table public.santa_children
      add constraint santa_children_attendee_type_source_check
      check (attendee_type_source in ('legacy', 'ticket_tailor', 'legacy_ticket_match', 'explicit_label', 'admin', 'box_office'));
  end if;
end $$;

-- Recover the original Ticket Tailor ticket type from retained webhook payloads.
update public.santa_children sc
set ticket_tailor_ticket_type_id = (
  select t->>'ticket_type_id'
  from public.ticket_tailor_webhook_events e
  cross join lateral jsonb_array_elements(coalesce(e.payload->'issued_tickets', '[]'::jsonb)) t
  where t->>'id' = sc.ticket_tailor_ticket_id
  order by e.received_at desc
  limit 1
)
where sc.ticket_tailor_ticket_id is not null
  and sc.ticket_tailor_ticket_type_id is null;

-- Only auto-classify records with strong evidence: the original Additional Adult
-- ticket type in the webhook payload, or an attendee explicitly labelled "Adult -".
update public.santa_children sc
set attendee_type = 'adult',
    attendee_type_source = case
      when exists (
        select 1
        from public.ticket_tailor_webhook_events e
        cross join lateral jsonb_array_elements(coalesce(e.payload->'issued_tickets', '[]'::jsonb)) t
        join lateral jsonb_array_elements(coalesce(e.payload->'line_items', '[]'::jsonb)) i
          on i->>'item_id' = t->>'ticket_type_id'
        where t->>'id' = sc.ticket_tailor_ticket_id
          and lower(coalesce(i->>'description', '')) like '%additional adult%'
      ) then 'legacy_ticket_match'
      else 'explicit_label'
    end
where sc.preferred_name ilike 'Adult - %'
   or exists (
      select 1
      from public.ticket_tailor_webhook_events e
      cross join lateral jsonb_array_elements(coalesce(e.payload->'issued_tickets', '[]'::jsonb)) t
      join lateral jsonb_array_elements(coalesce(e.payload->'line_items', '[]'::jsonb)) i
        on i->>'item_id' = t->>'ticket_type_id'
      where t->>'id' = sc.ticket_tailor_ticket_id
        and lower(coalesce(i->>'description', '')) like '%additional adult%'
   );

create index if not exists santa_children_attendee_type_idx
  on public.santa_children(attendee_type);
