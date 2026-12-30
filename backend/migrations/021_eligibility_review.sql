-- Grants are provisioned by authorized database operators. Application routes
-- never issue grants, and a role claim alone cannot convey this permission.
CREATE TABLE eligibility_reviewer_grants (
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  opportunity_id VARCHAR(255) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  reviewer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('rule_review', 'fact_review')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  CHECK (reviewer_id <> owner_id),
  PRIMARY KEY (owner_id, profile_id, opportunity_id, reviewer_id, operation)
);

CREATE TABLE eligibility_requirement_proposals (
  proposal_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  profile_id VARCHAR(255) REFERENCES profiles(id) ON DELETE SET NULL,
  opportunity_id VARCHAR(255) REFERENCES opportunities(id) ON DELETE SET NULL,
  proposal_key TEXT NOT NULL CHECK (proposal_key ~ '^[0-9a-f]{64}$'),
  candidate JSONB NOT NULL CHECK (jsonb_typeof(candidate) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requirement_id UUID,
  revision VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (status = 'approved' AND requirement_id IS NOT NULL AND revision IS NOT NULL)
    OR (status <> 'approved' AND requirement_id IS NULL AND revision IS NULL)
  ),
  UNIQUE (owner_id, profile_id, opportunity_id, proposal_key)
);

ALTER TABLE eligibility_facts ADD COLUMN revoked_at TIMESTAMPTZ;

CREATE TABLE eligibility_accreditation_submissions (
  submission_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  profile_id VARCHAR(255) REFERENCES profiles(id) ON DELETE SET NULL,
  opportunity_id VARCHAR(255) REFERENCES opportunities(id) ON DELETE SET NULL,
  submission_key TEXT NOT NULL CHECK (submission_key ~ '^[0-9a-f]{64}$'),
  declaration JSONB NOT NULL CHECK (jsonb_typeof(declaration) = 'object'),
  evidence JSONB NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  fact_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (status IN ('approved', 'revoked') AND fact_id IS NOT NULL)
    OR (status IN ('pending', 'rejected') AND fact_id IS NULL)
  ),
  UNIQUE (owner_id, profile_id, opportunity_id, submission_key)
);

-- Decision targets keep their history when a parent is detached.
CREATE TABLE eligibility_review_decisions (
  decision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id UUID REFERENCES eligibility_requirement_proposals(proposal_id),
  submission_id UUID REFERENCES eligibility_accreditation_submissions(submission_id),
  -- Preserve the actor identifier for audit even after the account is removed.
  actor_id UUID NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject', 'revoke')),
  reason VARCHAR(500) NOT NULL CHECK (length(btrim(reason)) > 0),
  input_key TEXT NOT NULL CHECK (input_key ~ '^[0-9a-f]{64}$'),
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(proposal_id, submission_id) = 1),
  CHECK (proposal_id IS NULL OR decision <> 'revoke'),
  UNIQUE (proposal_id, decision),
  UNIQUE (submission_id, decision)
);

CREATE INDEX eligibility_proposals_profile ON eligibility_requirement_proposals(profile_id);
CREATE INDEX eligibility_proposals_opportunity ON eligibility_requirement_proposals(opportunity_id);
CREATE INDEX eligibility_submissions_profile ON eligibility_accreditation_submissions(profile_id);
CREATE INDEX eligibility_submissions_opportunity ON eligibility_accreditation_submissions(opportunity_id);
CREATE INDEX eligibility_grants_profile ON eligibility_reviewer_grants(profile_id);
CREATE INDEX eligibility_grants_opportunity ON eligibility_reviewer_grants(opportunity_id);
CREATE INDEX eligibility_grants_reviewer ON eligibility_reviewer_grants(reviewer_id);
