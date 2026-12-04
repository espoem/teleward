-- One Directory provider for the Lighthouse run (same shape the Directory SEO e2e seeds). Idempotent.
DELETE FROM directory_providers WHERE natural_key = 'nrpzs:00064203:1000099999';
INSERT INTO directory_providers
  (id, natural_key, version, event_id, event_time, content_hash, ico, place_of_care_id, name, provider_type,
   specialties, address, contacts, attribution)
VALUES ('11111111-1111-4111-8111-111111111111', 'nrpzs:00064203:1000099999', 1, 'lighthouse-1', now(),
  'sha256:1111111111111111111111111111111111111111111111111111111111111111', '00064203', '1000099999',
  'Fakultní nemocnice v Motole', 'Fakultní nemocnice', ARRAY['pediatrie'],
  '{"region":"Hlavní město Praha","district":"Hlavní město Praha","municipality":"Praha","postal_code":"15006","country_code":"CZ"}',
  '{"phone":"+420 224 431 111"}',
  '{"source_name":"NRPZS (ÚZIS ČR)","licence":"CC BY 4.0","retrieved_at":"2026-11-28T12:10:00+01:00"}');
