-- Stable keyset pagination for an account, including identical receipt times.
CREATE INDEX submissions_owner_page ON app.submissions(subject,created_at DESC,id DESC);
DROP INDEX app.submissions_owner_time;
