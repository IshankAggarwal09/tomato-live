DROP TRIGGER IF EXISTS trg_rider_offers_immutable_accepted_at ON rider_offers;
DROP FUNCTION IF EXISTS prevent_accepted_at_mutation();

ALTER TABLE rider_offers
  DROP CONSTRAINT IF EXISTS chk_rider_offers_status_accepted_at,
  DROP CONSTRAINT IF EXISTS chk_rider_offers_accepted_before_expires,
  DROP CONSTRAINT IF EXISTS chk_rider_offers_accepted_after_created,
  DROP CONSTRAINT IF EXISTS chk_rider_offers_expires_after_created;
