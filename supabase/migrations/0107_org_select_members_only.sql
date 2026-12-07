-- Security: reading an org requires current membership.
--
-- orgs_select (0002) also passed for `created_by = auth.uid()`, so a förening's creator who later
-- left or was removed could still read its row (name, settings, the invite code: a way back in)
-- and pages that took "the row is readable" as membership loaded member data for them.
--
-- The creator clause existed for one case: `insert ... returning` (createOrg) checks the new row
-- against this policy before the AFTER INSERT trigger (orgs_add_creator_as_admin) has added the
-- creator's membership. It now holds only inside the creating transaction: `created_at` defaults to
-- now() (the transaction's start) and has no client insert or update grant, so a later request's
-- now() is always newer. Every read after that needs a membership row, like for anyone else.
--
-- Backward compatible with the deployed code (one policy's condition changed, nothing else touched): creation reads its row back as before;
-- only someone who is not a member stops seeing the org. No grant changes (service_role untouched).

-- One atomic statement (no moment without a SELECT policy); the role (authenticated) is kept.
alter policy orgs_select on public.orgs
  using (public.is_org_member(id) or (created_by = (select auth.uid()) and created_at = now()));
