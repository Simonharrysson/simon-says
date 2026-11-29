-- Follow-ups from the security re-review of PR #81 (doc_share_revocations, 0053/0070/0077).
--
-- (a) A queued revocation could run after the person had rejoined and was entitled to the meeting
--     again: it removed their new access by permission id (Drive gives an account the same id on
--     every share, and a re-share made while the old one was still there is recorded as
--     preexisting, without an id). The reconcile now records whose share it was and of which
--     meeting, so the cron re-checks membership and visibility (foretag_viewer_ids) right before
--     it calls Google, and leaves the access alone when they may see the meeting again.
-- (b) No schema change: a revocation that keeps failing for a reason other than a lapsed grant is
--     kept and flagged with blocked_at after its last try (it was deleted), so admins see it.
--
-- Additive and backward compatible: two nullable columns; rows queued before (and by the account
-- deletion trigger, whose account is gone) have neither and run as before. Neither column cascades:
-- a deleted meeting or account must never drop access that still has to go.

alter table public.doc_share_revocations
  add column meeting_id uuid references public.meetings (id) on delete set null,
  add column user_id uuid references auth.users (id) on delete set null;

comment on column public.doc_share_revocations.meeting_id is 'The meeting whose share this was (reconcile, 0078); null for older rows and account deletions.';
comment on column public.doc_share_revocations.user_id is 'Whose share this was (reconcile, 0078): re-checked at run time, never revoked while they may see the meeting.';
