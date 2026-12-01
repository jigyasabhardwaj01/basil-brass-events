-- A version counter on each guest's state, for safe concurrent writes.
--
-- Applying a reply is read-modify-write: load the state, fold the reply into
-- it, save it back. Two replies from the same guest arriving together — or a
-- reply landing while a tick is recording a reminder — could each read the
-- same row and the slower write would erase the faster one. Dietary notes
-- accumulate, so that loss is silent.
--
-- The writer now states which version it read. If the row has moved on, the
-- update touches nothing, the caller re-reads and folds the reply again.

alter table guest_state
  add column if not exists version integer not null default 0;
