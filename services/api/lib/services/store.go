package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrConflict = errors.New("event identity reused with different data")
var ErrForbidden = errors.New("device not authorised or not assigned at observation time")

type Store struct{ Pool *pgxpool.Pool }

func New(ctx context.Context, url string) (*Store, error) {
	c, e := pgxpool.ParseConfig(url)
	if e != nil {
		return nil, e
	}
	c.MaxConns = 10
	c.ConnConfig.RuntimeParams["statement_timeout"] = "10000"
	p, e := pgxpool.NewWithConfig(ctx, c)
	if e != nil {
		return nil, e
	}
	if e = p.Ping(ctx); e != nil {
		p.Close()
		return nil, e
	}
	var privileged bool
	// Membership matters too: SET ROLE can acquire owner/BYPASSRLS privileges
	// even when the login itself has neither privileged flag.
	e = p.QueryRow(ctx, `SELECT
 EXISTS(SELECT 1 FROM pg_roles r WHERE (r.rolsuper OR r.rolbypassrls)
        AND pg_has_role(current_user,r.oid,'MEMBER'))
 OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='app' AND c.relkind IN ('r','p')
           AND pg_has_role(current_user,c.relowner,'MEMBER'))`).Scan(&privileged)
	if e != nil || privileged {
		p.Close()
		return nil, errors.New("API database role must not own application tables or acquire RLS-bypassing privileges")
	}
	return &Store{p}, nil
}
func (s *Store) Device(ctx context.Context, token string) (Principal, error) {
	h := sha256.Sum256([]byte(token))
	var p Principal
	e := s.Pool.QueryRow(ctx, "SELECT id,org_id FROM app.authenticate_device($1)", hex.EncodeToString(h[:])).Scan(&p.DeviceID, &p.OrgID)
	return p, e
}
func (s *Store) UserDevice(ctx context.Context, subject, device string) (Principal, error) {
	var p Principal
	e := s.Pool.QueryRow(ctx, "SELECT id,org_id FROM app.authenticate_user($1,$2)", subject, device).Scan(&p.DeviceID, &p.OrgID)
	p.Subject = subject
	return p, e
}

var ErrWindow = errors.New("reading outside the configured upload window")

func checkWindow(ctx context.Context, tx pgx.Tx, at time.Time) error {
	var ok bool
	if err := tx.QueryRow(ctx, "SELECT $1::timestamptz>=now()-app.upload_window()", at).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return ErrWindow
	}
	return nil
}
func (s *Store) Ingest(ctx context.Context, p Principal, b Batch) (Result, error) {
	var result Result
	tx, e := s.Pool.Begin(ctx)
	if e != nil {
		return result, e
	}
	defer tx.Rollback(ctx)
	if _, e = tx.Exec(ctx, "SELECT set_config('app.org_id',$1,true)", p.OrgID); e != nil {
		return result, e
	}
	var publish bool
	// Lock device to serialize revocation/assignment administrative changes with uploads.
	e = tx.QueryRow(ctx, "SELECT app.lock_device($1)", p.DeviceID).Scan(&publish)
	if e != nil {
		return result, ErrForbidden
	}
	// Single commit-ordered watermark. Bounded batches keep its critical section short.
	e = tx.QueryRow(ctx, "UPDATE app.revision SET value=value+1 RETURNING value").Scan(&result.Revision)
	if e != nil {
		return result, e
	}
	changed := map[string]bool{}
	events := append([]Event(nil), b.Events...)
	sort.SliceStable(events, func(i, j int) bool { return events[i].ObservedAt.Before(events[j].ObservedAt) })
	if len(events) > 0 {
		if err := checkWindow(ctx, tx, events[0].ObservedAt); err != nil {
			return result, err
		}
	}
	for _, event := range events {
		event.ObservedAt = event.ObservedAt.UTC()
		if event.QualityFlags == nil {
			event.QualityFlags = []string{}
		}
		raw, _ := json.Marshal(event)
		hash := sha256.Sum256(raw)
		digest := hex.EncodeToString(hash[:])
		// The revision lock serializes checks across concurrent batches. Test both
		// neighbours for late events. Never reserve a key for a skipped sample.
		var tooClose bool
		err := tx.QueryRow(ctx, `SELECT NOT EXISTS(SELECT FROM app.event_keys WHERE device_id=$1 AND event_id=$2)
   AND EXISTS(SELECT FROM app.event_keys WHERE device_id=$1 AND observed_at>$3::timestamptz-interval '60 seconds' AND observed_at<$3::timestamptz+interval '60 seconds')`, p.DeviceID, event.ID, event.ObservedAt).Scan(&tooClose)
		if err != nil {
			return result, err
		}
		if tooClose {
			result.Skipped++
			continue
		}
		tag, err := tx.Exec(ctx, "INSERT INTO app.event_keys(device_id,event_id,org_id,payload_hash,observed_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", p.DeviceID, event.ID, p.OrgID, digest, event.ObservedAt)
		if err != nil {
			return result, err
		}
		if tag.RowsAffected() == 0 {
			var old string
			if err = tx.QueryRow(ctx, "SELECT payload_hash FROM app.event_keys WHERE device_id=$1 AND event_id=$2", p.DeviceID, event.ID).Scan(&old); err != nil {
				return result, err
			}
			if old != digest {
				return result, ErrConflict
			}
			result.Duplicates++
			continue
		}
		var venue string
		var atVenue *bool
		err = tx.QueryRow(ctx, "SELECT a.venue_id,a.publish_at_venue FROM app.assignments a JOIN app.venues v ON v.id=a.venue_id WHERE a.device_id=$1 AND a.valid_during @> $2::timestamptz AND v.org_id=$3", p.DeviceID, event.ObservedAt, p.OrgID).Scan(&venue, &atVenue)
		if errors.Is(err, pgx.ErrNoRows) {
			return result, ErrForbidden
		}
		if err != nil {
			return result, err
		}
		eligible := publish
		if atVenue != nil {
			eligible = *atVenue
		}
		_, err = tx.Exec(ctx, `INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,temperature,humidity,pm25,source,schema_version,quality_flags,published) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, p.OrgID, p.DeviceID, event.ID, venue, event.ObservedAt, event.CO2, event.Temperature, event.Humidity, event.PM25, event.Source, event.SchemaVersion, event.QualityFlags, eligible)
		if err != nil {
			return result, err
		}
		if eligible {
			_, err = tx.Exec(ctx, `INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,temperature,humidity,pm25,revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(venue_id) DO UPDATE SET device_id=excluded.device_id,event_id=excluded.event_id,observed_at=excluded.observed_at,co2=excluded.co2,temperature=excluded.temperature,humidity=excluded.humidity,pm25=excluded.pm25,revision=excluded.revision WHERE (excluded.observed_at,excluded.event_id)>(app.latest.observed_at,app.latest.event_id)`, venue, p.OrgID, p.DeviceID, event.ID, event.ObservedAt, event.CO2, event.Temperature, event.Humidity, event.PM25, result.Revision)
			if err != nil {
				return result, err
			}
			// A late sample changes the chart even when it loses the latest-state comparison.
			changed[venue] = true
		}
		result.Accepted++
	}
	if len(events) > 0 && result.Skipped == len(events) {
		// Deferred rollback cancels the watermark increment for an empty upload.
		result.Revision--
		return result, nil
	}
	ids := []string{}
	for id := range changed {
		ids = append(ids, id)
	}
	_, e = tx.Exec(ctx, "INSERT INTO app.outbox(revision,venue_ids) VALUES($1,$2)", result.Revision, ids)
	if e != nil {
		return result, e
	}
	e = tx.Commit(ctx)
	return result, e
}

const boundsWhere = `latitude BETWEEN $2 AND $4 AND (($1::float8<$3::float8 AND longitude BETWEEN $1 AND $3) OR ($1::float8>$3::float8 AND (longitude>=$1 OR longitude<=$3)))`

func (s *Store) Snapshot(ctx context.Context, b Bounds, filters ...MapFilter) (Snapshot, error) {
	f := DefaultMapFilter()
	if len(filters) > 0 {
		f = filters[0]
	}
	out := Snapshot{Points: []Point{}}
	tx, e := s.Pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if e != nil {
		return out, e
	}
	defer tx.Rollback(ctx)
	if e = tx.QueryRow(ctx, "SELECT value FROM app.revision").Scan(&out.Revision); e != nil {
		return out, e
	}
	co2Range := "(co2 BETWEEN $5 AND $6 OR (observed_at IS NULL AND $5=0 AND $6=100000))"
	source := "app.public_latest()"
	columns := "*, NULL::float8 AS value"
	args := []any{b.West, b.South, b.East, b.North, f.Min, f.Max, f.Since, f.Until}
	if f.Measurement() != "co2" {
		co2Range = "((co2 IS NULL AND $5::float8 <= 0 AND $6::float8 >= 100000) OR co2 BETWEEN $5 AND $6)"
		if f.PlaceType != "" {
			source = "app.public_map_measurement_by_type($9,$10)"
			columns = "*"
			args = append(args, f.Measurement(), f.PlaceType)
		} else {
			source = "app.public_map_measurement($9)"
			columns = "*"
			args = append(args, f.Measurement())
		}
	} else if f.PlaceType != "" {
		source = "app.public_latest_by_type($9)"
		columns = "*, NULL::float8 AS value"
		args = append(args, f.PlaceType)
	}
	rows, e := tx.Query(ctx, "SELECT "+columns+" FROM "+source+" WHERE "+boundsWhere+" AND "+co2Range+" AND ($7::timestamptz IS NULL OR observed_at>=$7) AND ($8::timestamptz IS NULL OR observed_at<$8) ORDER BY id LIMIT 2001", args...)
	if e != nil {
		return out, e
	}
	defer rows.Close()
	for rows.Next() {
		var p Point
		if e = rows.Scan(&p.ID, &p.Name, &p.Address, &p.Longitude, &p.Latitude, &p.CO2, &p.ObservedAt, &p.Revision, &p.Value); e != nil {
			return out, e
		}
		out.Points = append(out.Points, p)
	}
	if e = rows.Err(); e != nil {
		return out, e
	}
	if len(out.Points) > 2000 {
		out.Truncated = true
		out.Points = out.Points[:2000]
	}
	return out, tx.Commit(ctx)
}
func (s *Store) Detail(ctx context.Context, id string) (VenueDetail, error) {
	var p VenueDetail
	e := s.Pool.QueryRow(ctx, "SELECT v.*,app.public_credit(v.id),app.public_summary_hour(v.id) FROM app.public_venue(app.public_venue_id($1)) v", id).Scan(&p.ID, &p.Name, &p.Address, &p.Longitude, &p.Latitude, &p.CO2, &p.ObservedAt, &p.Revision, &p.Temperature, &p.Humidity, &p.PM25, &p.PlaceType, &p.Credit, &p.SummaryHour)
	return p, e
}
func (s *Store) History(ctx context.Context, id string, from, to time.Time) ([]HistoryPoint, error) {
	out := []HistoryPoint{}
	rows, e := s.Pool.Query(ctx, "SELECT * FROM app.public_history_metrics(app.public_venue_id($1),$2,$3)", id, from, to)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var p HistoryPoint
		if e = rows.Scan(&p.Time, &p.CO2, &p.Count, &p.Temperature, &p.TemperatureCount, &p.Humidity, &p.HumidityCount, &p.PM25, &p.PM25Count); e != nil {
			return nil, e
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
func (s *Store) Revision(ctx context.Context) (int64, error) {
	var n int64
	e := s.Pool.QueryRow(ctx, "SELECT coalesce(max(revision),0) FROM app.outbox").Scan(&n)
	return n, e
}
func (s *Store) Tile(ctx context.Context, z, x, y int, filters ...MapFilter) ([]byte, error) {
	f := DefaultMapFilter()
	if len(filters) > 0 {
		f = filters[0]
	}
	var data []byte
	if f.Measurement() != "co2" {
		if f.PlaceType != "" {
			e := s.Pool.QueryRow(ctx, "SELECT app.metric_tile_by_type($1,$2,$3,$4,$5,$6,$7,$8,$9)", z, x, y, f.Min, f.Max, f.Since, f.Until, f.Measurement(), f.PlaceType).Scan(&data)
			return data, e
		}
		e := s.Pool.QueryRow(ctx, "SELECT app.metric_tile($1,$2,$3,$4,$5,$6,$7,$8)", z, x, y, f.Min, f.Max, f.Since, f.Until, f.Measurement()).Scan(&data)
		return data, e
	}
	if f.PlaceType != "" {
		e := s.Pool.QueryRow(ctx, "SELECT app.filtered_tile_by_type($1,$2,$3,$4,$5,$6,$7,$8)", z, x, y, f.Min, f.Max, f.Since, f.Until, f.PlaceType).Scan(&data)
		return data, e
	}
	e := s.Pool.QueryRow(ctx, "SELECT app.filtered_tile_by_type($1,$2,$3,$4,$5,$6,$7,NULL)", z, x, y, f.Min, f.Max, f.Since, f.Until).Scan(&data)
	return data, e
}

// LiveDelta includes the current public point when its history changed, even
// for a late sample. Only return points from the authorised viewport snapshot.
// Do not expose raw outbox identifiers, which can include private venues.
func (s *Store) LiveDelta(ctx context.Context, after int64, snapshot Snapshot) ([]Point, bool) {
	delta := []Point{}
	if after < 0 || snapshot.Truncated {
		return delta, true
	}
	rows, err := s.Pool.Query(ctx, `SELECT resync,venue_ids FROM app.outbox
      WHERE revision>$1 AND revision<=$2 ORDER BY revision LIMIT 2001`, after, snapshot.Revision)
	if err != nil {
		return delta, true
	}
	defer rows.Close()
	changed := make(map[string]bool)
	n := 0
	for rows.Next() {
		var resync bool
		var ids []string
		n++
		if n > 2000 || rows.Scan(&resync, &ids) != nil || resync {
			return delta, true
		}
		for _, id := range ids {
			changed[id] = true
			if len(changed) > 2000 {
				return delta, true
			}
		}
	}
	if rows.Err() != nil {
		return delta, true
	}
	for _, point := range snapshot.Points {
		if point.Revision > after || changed[point.ID] {
			delta = append(delta, point)
		}
	}
	return delta, false
}
func (s *Store) Search(ctx context.Context, q string) ([]Point, error) {
	return s.SearchNear(ctx, q, 0, 0, false)
}
func (s *Store) SearchNear(ctx context.Context, q string, nearLon, nearLat float64, useNear bool) ([]Point, error) {
	out := []Point{}
	query := "SELECT * FROM app.public_latest() WHERE position(lower($1) in lower(name||' '||address))>0 ORDER BY name LIMIT 10"
	args := []any{q}
	if useNear {
		query = "SELECT * FROM app.public_latest() WHERE position(lower($1) in lower(name||' '||address))>0 ORDER BY ST_DistanceSphere(ST_SetSRID(ST_MakePoint(longitude,latitude),4326), ST_SetSRID(ST_MakePoint($2,$3),4326)), name LIMIT 10"
		args = append(args, nearLon, nearLat)
	}
	rows, e := s.Pool.Query(ctx, query, args...)
	if e != nil {
		return out, e
	}
	defer rows.Close()
	for rows.Next() {
		var p Point
		if e = rows.Scan(&p.ID, &p.Name, &p.Address, &p.Longitude, &p.Latitude, &p.CO2, &p.ObservedAt, &p.Revision); e != nil {
			return nil, e
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
func (s *Store) SearchCredit(ctx context.Context, max int) bool {
	var ok bool
	return s.Pool.QueryRow(ctx, "SELECT app.take_search_credit($1)", max).Scan(&ok) == nil && ok
}
func NotFound(err error) bool { return errors.Is(err, pgx.ErrNoRows) }
func TileValid(z, x, y int) bool {
	return z >= 0 && z <= 20 && x >= 0 && y >= 0 && x < (1<<z) && y < (1<<z)
}
func (s *Store) Health(ctx context.Context) error {
	if e := s.Pool.Ping(ctx); e != nil {
		return fmt.Errorf("database unavailable")
	}
	return nil
}
