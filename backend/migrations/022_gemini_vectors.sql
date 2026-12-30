-- Preserve existing provider vectors and retain previous Gemini revisions for rollback.
CREATE TABLE gemini_opportunity_embeddings (
  opportunity_id VARCHAR(255) NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  category_code VARCHAR(100),
  department VARCHAR(100),
  contract_type VARCHAR(100),
  amount NUMERIC,
  embedding_model TEXT NOT NULL,
  text_hash TEXT,
  embedding vector(768) NOT NULL,
  indexed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (opportunity_id, embedding_model),
  CHECK (embedding_model LIKE 'gemini:%')
);

CREATE INDEX idx_gemini_opportunity_embeddings_model
  ON gemini_opportunity_embeddings (embedding_model);

CREATE TABLE gemini_profile_embeddings (
  profile_id VARCHAR(255) NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  embedding_model TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  embedding vector(768) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  PRIMARY KEY (profile_id, embedding_model),
  CHECK (embedding_model LIKE 'gemini:%')
);
