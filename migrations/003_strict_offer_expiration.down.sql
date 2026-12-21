ALTER TABLE rider_offers
  DROP CONSTRAINT IF EXISTS chk_rider_offers_accepted_before_expires,
  ADD CONSTRAINT chk_rider_offers_accepted_before_expires
    CHECK (accepted_at IS NULL OR accepted_at <= expires_at);
