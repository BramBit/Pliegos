-- Reviewed rules and verified facts are populated only by a trusted review procedure.
-- Removing a parent detaches the scoped record from API access. Retention and
-- deletion of detached records are governed separately.
CREATE TABLE eligibility_requirements (
  review_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  opportunity_id VARCHAR(255) REFERENCES opportunities(id) ON DELETE SET NULL,
  requirement_id UUID NOT NULL,
  revision VARCHAR(100) NOT NULL,
  reviewed_by VARCHAR(255) NOT NULL CHECK (length(reviewed_by) > 0),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  document_coverage TEXT NOT NULL CHECK (document_coverage IN ('complete', 'incomplete', 'unresolved')),
  rule JSONB NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  UNIQUE (owner_id, opportunity_id, requirement_id, revision)
);

CREATE TABLE eligibility_facts (
  fact_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  profile_id VARCHAR(255) REFERENCES profiles(id) ON DELETE SET NULL,
  opportunity_id VARCHAR(255) REFERENCES opportunities(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('self_declared', 'verified')),
  declaration_key TEXT,
  fact JSONB NOT NULL CHECK (jsonb_typeof(fact) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (state = 'self_declared' AND declaration_key IS NOT NULL AND declaration_key ~ '^[0-9a-f]{64}$')
    OR (state = 'verified' AND declaration_key IS NULL)
  ),
  UNIQUE (owner_id, profile_id, opportunity_id, declaration_key)
);

CREATE INDEX eligibility_facts_verified_scope
  ON eligibility_facts (owner_id, profile_id, opportunity_id, fact_id)
  WHERE state = 'verified';

CREATE TABLE eligibility_evaluations (
  evaluation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
  profile_id VARCHAR(255) REFERENCES profiles(id) ON DELETE SET NULL,
  opportunity_id VARCHAR(255) REFERENCES opportunities(id) ON DELETE SET NULL,
  requirement_id UUID NOT NULL,
  -- Keep the reference even if a declaration is removed so the evaluation becomes stale.
  declaration_id UUID,
  reference_date DATE NOT NULL,
  input_fingerprint TEXT NOT NULL CHECK (input_fingerprint ~ '^[0-9a-f]{64}$'),
  evaluator_version VARCHAR(100) NOT NULL,
  assessment JSONB NOT NULL CHECK (jsonb_typeof(assessment) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (owner_id, profile_id, opportunity_id, input_fingerprint)
);

CREATE INDEX eligibility_evaluations_profile
  ON eligibility_evaluations (profile_id);
CREATE INDEX eligibility_evaluations_opportunity
  ON eligibility_evaluations (opportunity_id);
CREATE INDEX eligibility_facts_profile ON eligibility_facts (profile_id);
CREATE INDEX eligibility_facts_opportunity ON eligibility_facts (opportunity_id);
CREATE INDEX eligibility_requirements_opportunity ON eligibility_requirements (opportunity_id);
