CREATE TABLE opportunity_document_uploads (
  file_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opportunity_id VARCHAR(255) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual_upload' CHECK (source = 'manual_upload'),
  file_name VARCHAR(255) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 VARCHAR(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_content BYTEA NOT NULL CHECK (octet_length(file_content) = size_bytes),
  official_document_id VARCHAR(255),
  validated_portfolio_id TEXT,
  association_validated_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'extracted', 'no_extractable_text', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_token UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  extractor_version TEXT,
  page_count INTEGER CHECK (page_count > 0),
  pages JSONB NOT NULL DEFAULT '[]',
  error TEXT,
  limitations TEXT[] NOT NULL DEFAULT '{}',
  UNIQUE (owner_id, opportunity_id, sha256),
  CHECK (
    (official_document_id IS NULL AND validated_portfolio_id IS NULL AND association_validated_at IS NULL)
    OR
    (official_document_id IS NOT NULL AND validated_portfolio_id IS NOT NULL AND association_validated_at IS NOT NULL)
  ),
  CHECK ((status = 'processing') = (lease_token IS NOT NULL))
);

CREATE INDEX idx_document_uploads_work ON opportunity_document_uploads (available_at, file_id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX idx_document_uploads_opportunity ON opportunity_document_uploads (opportunity_id);
