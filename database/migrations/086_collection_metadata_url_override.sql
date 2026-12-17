-- One optional bootstrap setting per collection. Existing collections use their original source.
ALTER TABLE collections ADD COLUMN metadata_url_override TEXT;
