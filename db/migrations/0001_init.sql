-- Basil & Brass — initial schema (plain Postgres; applied to Neon).
--
-- Shapes follow src/lib/types.ts exactly. The engine never sees this file:
-- it stays pure, and the repository layer translates rows to and from the
-- domain types.
--
-- The one rule worth stating out loud: outbox.dedupe_key is unique, and a
-- row is written BEFORE the email is sent. That is what turns "maximum 2
-- reminders" from an intention into a guarantee, even if a cron tick is
-- delivered twice.

create table if not exists events (
  id                   uuid primary key default gen_random_uuid(),
  event_id             text not null unique,          -- "EV-01", from the workbook
  name                 text not null,
  host_email           text not null,
  venue_capacity       integer not null check (venue_capacity > 0),
  reminder_gap_minutes integer not null check (reminder_gap_minutes > 0),
  rsvp_window_minutes  integer not null check (rsvp_window_minutes > 0),
  status               text not null default 'draft'
                         check (status in ('draft', 'running', 'closed')),
  started_at           timestamptz,
  closes_at            timestamptz,
  created_at           timestamptz not null default now()
);

create table if not exists guests (
  id       uuid primary key default gen_random_uuid(),
  event_id uuid not null references events (id) on delete cascade,
  guest_id text not null,                             -- "G001"
  name     text not null,
  email    text not null,
  vip      boolean not null default false,
  unique (event_id, guest_id)
);

create index if not exists guests_event_idx on guests (event_id);

-- One row per guest: everything they have told us so far.
create table if not exists guest_state (
  event_id              uuid not null references events (id) on delete cascade,
  guest_id              text not null,
  attending             boolean,                      -- null until clear
  plus_ones             integer not null default 0 check (plus_ones >= 0),
  dietary               text[] not null default '{}',
  opted_out             boolean not null default false,
  replied_at            timestamptz,                  -- first substantive reply
  reminders_sent        integer not null default 0,
  clarifications_sent   integer not null default 0,
  pending_clarification boolean not null default false,
  last_contacted_at     timestamptz,
  primary key (event_id, guest_id),
  foreign key (event_id, guest_id) references guests (event_id, guest_id)
    on delete cascade
);

-- The send ledger. Written before the send, never after.
create table if not exists outbox (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null references events (id) on delete cascade,
  guest_id   text,                                    -- null for host-only mail
  kind       text not null check (kind in (
               'invite', 'reminder', 'clarify', 'waitlist',
               'escalation', 'final_headcount', 'validation_error')),
  "to"       text not null,
  subject    text not null,
  body       text not null,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  simulated  boolean not null default false,          -- true when no Resend key
  error      text
);

-- The exactly-once guarantee lives here.
create unique index if not exists outbox_dedupe_key_idx on outbox (dedupe_key);
create index if not exists outbox_event_idx on outbox (event_id, created_at desc);

create table if not exists inbox (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references events (id) on delete cascade,
  guest_id    text,                                   -- null = unresolved tray
  raw_text    text not null,
  received_at timestamptz not null default now(),
  verdict     jsonb,                                  -- the ParsedReply
  source      text check (source in ('rules', 'llm'))
);

create index if not exists inbox_event_idx on inbox (event_id, received_at desc);

-- Every decision, with its reason. The agency's problem is not trusting the
-- number; a number with no trail is just a differently untrusted number.
create table if not exists audit (
  id       uuid primary key default gen_random_uuid(),
  event_id uuid not null references events (id) on delete cascade,
  at       timestamptz not null default now(),
  kind     text not null,
  detail   jsonb not null default '{}'::jsonb
);

create index if not exists audit_event_idx on audit (event_id, at desc);
