-- Dietary needs become {requirement, count} rather than bare labels.
--
-- The caterer cooks per person. "Yes, bringing my wife, we're both
-- vegetarian" is two vegetarian meals, and the old text[] column could only
-- say "Vegetarian" once. Counting per person also lets the report state how
-- many attendees need nothing, so the dietary block adds up to the headcount
-- and a host can check the arithmetic.
--
-- Done as add-copy-swap rather than ALTER TYPE ... USING, because Postgres
-- will not accept a subquery in a transform expression and unnesting an
-- array into objects needs one. Existing rows carry over as one person per
-- requirement, which is what they meant under the old shape.

alter table guest_state
  add column if not exists dietary_items jsonb not null default '[]'::jsonb;

update guest_state
   set dietary_items = coalesce(
     (select jsonb_agg(jsonb_build_object('requirement', d, 'count', 1))
        from unnest(dietary) as d),
     '[]'::jsonb
   )
 where dietary_items = '[]'::jsonb;

alter table guest_state drop column if exists dietary;
alter table guest_state rename column dietary_items to dietary;
