ALTER TABLE opportunity_document_uploads
  DROP CONSTRAINT opportunity_document_uploads_status_check,
  ADD CONSTRAINT opportunity_document_uploads_status_check
    CHECK (status IN ('pending', 'processing', 'extracted', 'partially_extracted', 'no_extractable_text', 'failed'));

-- Results saved by 018 contain only pages with digital text.
UPDATE opportunity_document_uploads AS upload
SET pages = (
  SELECT jsonb_agg(
    page || '{"extractionMethod":"digital","status":"extracted","error":null}'::jsonb
    ORDER BY ordinal
  )
  FROM jsonb_array_elements(upload.pages) WITH ORDINALITY AS previous(page, ordinal)
)
WHERE jsonb_array_length(pages) > 0;
