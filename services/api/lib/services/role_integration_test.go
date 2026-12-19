package services

import (
	"context"
	"github.com/jackc/pgx/v5"
	"net/url"
	"os"
	"strings"
	"testing"
)

func TestStartupRejectsOwnerAndPrivilegeMembership(t *testing.T) {
	dsn := os.Getenv("INTEGRATION_DATABASE_URL")
	if dsn == "" {
		t.Skip("isolated test database required")
	}
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil || cfg.Database != "icaan_test" {
		t.Fatal("refusing non-test database")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, os.Getenv("ADMIN_TEST_URL"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	suffix := strings.ReplaceAll(testID(), "-", "")
	login := "test_login_" + suffix
	owner := "test_owner_" + suffix
	privileged := "test_bypass_" + suffix
	table := "test_owned_" + suffix
	password := testID() + testID()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, e := admin.Exec(ctx, query, args...); e != nil {
			t.Fatal(e)
		}
	}
	var create string
	if err = admin.QueryRow(ctx, "SELECT format('CREATE ROLE %I LOGIN PASSWORD %L',$1::text,$2::text)", login, password).Scan(&create); err != nil {
		t.Fatal(err)
	}
	exec(create)
	defer func() {
		admin.Exec(ctx, "DROP TABLE IF EXISTS "+pgx.Identifier{"app", table}.Sanitize())
		for _, role := range []string{login, owner, privileged} {
			if _, e := admin.Exec(ctx, "DROP ROLE IF EXISTS "+pgx.Identifier{role}.Sanitize()); e != nil {
				t.Error("test role cleanup failed", e)
			}
		}
	}()
	exec("CREATE ROLE " + pgx.Identifier{owner}.Sanitize() + " NOLOGIN")
	exec("CREATE ROLE " + pgx.Identifier{privileged}.Sanitize() + " NOLOGIN BYPASSRLS")
	exec("CREATE TABLE " + pgx.Identifier{"app", table}.Sanitize() + "(id integer)")
	exec("ALTER TABLE " + pgx.Identifier{"app", table}.Sanitize() + " OWNER TO " + pgx.Identifier{owner}.Sanitize())
	testURL, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	testURL.User = url.UserPassword(login, password)
	reject := func() {
		t.Helper()
		s, e := New(ctx, testURL.String())
		if s != nil {
			s.Pool.Close()
		}
		if e == nil || !strings.Contains(e.Error(), "must not own application tables") {
			t.Fatal("expected privilege guard rejection", e)
		}
	}
	exec("GRANT " + pgx.Identifier{owner}.Sanitize() + " TO " + pgx.Identifier{login}.Sanitize())
	reject()
	exec("REVOKE " + pgx.Identifier{owner}.Sanitize() + " FROM " + pgx.Identifier{login}.Sanitize())
	exec("ALTER TABLE " + pgx.Identifier{"app", table}.Sanitize() + " OWNER TO " + pgx.Identifier{login}.Sanitize())
	reject()
	exec("ALTER TABLE " + pgx.Identifier{"app", table}.Sanitize() + " OWNER TO postgres")
	exec("GRANT " + pgx.Identifier{privileged}.Sanitize() + " TO " + pgx.Identifier{login}.Sanitize())
	reject()
}
