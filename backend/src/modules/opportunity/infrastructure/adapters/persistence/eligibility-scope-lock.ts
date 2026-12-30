import type { PoolClient } from 'pg';

// Call after the profile and opportunity row locks. Rules and pending amendments
// are shared by all of an owner's profiles for the same opportunity.
export async function lockEligibilityScope(
  client: PoolClient,
  ownerId: string,
  opportunityId: string,
): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('eligibility:' || $1), hashtext($2))",
    [ownerId, opportunityId],
  );
}
