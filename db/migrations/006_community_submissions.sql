-- Community observations are a separate, private review queue. They never feed
-- the public sensor map without a future explicit moderation/import workflow.
CREATE TABLE app.submissions (
 id uuid NOT NULL, subject uuid NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 address text NOT NULL CHECK(length(address) BETWEEN 1 AND 300),
 latitude double precision NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude double precision NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 co2 double precision NOT NULL CHECK(co2 BETWEEN 0 AND 100000),
 observed_at timestamptz NOT NULL, instrument text NOT NULL CHECK(length(instrument) BETWEEN 1 AND 160),
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','published','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(subject,id)
);
CREATE INDEX submissions_owner_time ON app.submissions(subject,created_at DESC);
ALTER TABLE app.submissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY submission_owner ON app.submissions TO icaan_api
 USING(subject=nullif(current_setting('app.subject',true),'')::uuid)
 WITH CHECK(subject=nullif(current_setting('app.subject',true),'')::uuid AND status='pending');
GRANT SELECT,INSERT ON app.submissions TO icaan_api;
