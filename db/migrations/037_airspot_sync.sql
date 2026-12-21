-- Operator-only replay ledger. A source UUID must survive raw-data archival.
CREATE TABLE app.airspot_sync (
    event_id uuid PRIMARY KEY,
    fingerprint text NOT NULL,
    state text NOT NULL CHECK (state IN ('published','review','skipped')),
    reason text NOT NULL,
    venue_id uuid REFERENCES app.venues,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    CHECK (state <> 'published' OR venue_id IS NOT NULL)
);
ALTER TABLE app.airspot_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.airspot_sync FROM PUBLIC, icaan_api;
