ALTER TABLE rider_offers
  ADD CONSTRAINT chk_rider_offers_expires_after_created
    CHECK (expires_at > created_at),
  ADD CONSTRAINT chk_rider_offers_accepted_after_created
    CHECK (accepted_at IS NULL OR accepted_at >= created_at),
  ADD CONSTRAINT chk_rider_offers_accepted_before_expires
    CHECK (accepted_at IS NULL OR accepted_at <= expires_at),
  ADD CONSTRAINT chk_rider_offers_status_accepted_at
    CHECK (
      (status IN ('ACCEPTED', 'COMPLETED') AND accepted_at IS NOT NULL)
      OR (status IN ('PENDING', 'EXPIRED', 'REJECTED') AND accepted_at IS NULL)
      OR (status = 'CANCELLED')
    );

CREATE OR REPLACE FUNCTION prevent_accepted_at_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.accepted_at IS NOT NULL AND NEW.accepted_at IS DISTINCT FROM OLD.accepted_at THEN
    RAISE EXCEPTION 'accepted_at is immutable once set'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_rider_offers_immutable_accepted_at
  BEFORE UPDATE ON rider_offers
  FOR EACH ROW
  EXECUTE FUNCTION prevent_accepted_at_mutation();
