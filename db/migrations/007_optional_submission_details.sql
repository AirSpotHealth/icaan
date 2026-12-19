-- A map pin supplies location; address and instrument are optional metadata.
-- Empty values mean not supplied, never inferred measurements or fake details.
ALTER TABLE app.submissions DROP CONSTRAINT submissions_address_check;
ALTER TABLE app.submissions ADD CONSTRAINT submissions_address_check CHECK(length(address)<=300);
ALTER TABLE app.submissions DROP CONSTRAINT submissions_instrument_check;
ALTER TABLE app.submissions ADD CONSTRAINT submissions_instrument_check CHECK(length(instrument)<=160);
