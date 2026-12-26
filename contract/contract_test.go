// Package contract checks the Go module against the examples it shares with
// the TypeScript package.
package contract

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/adrianmross/appkit/apperr"
	"github.com/adrianmross/appkit/httpx"
	"github.com/adrianmross/appkit/session"
)

type cases struct {
	Keys []struct{ Marker, Secret, Prefix, Hash string }

	RequestHashes []struct{ Method, Path, Query, Body, Hash string } `json:"request_hashes"`

	Idempotency []struct {
		Name, Key, Body, Code string
		Status, Runs          int
		Replayed              bool
	}
	Errors []struct {
		Name   string
		Status int
		Body   map[string]any
	}
}

func load(t *testing.T) cases {
	t.Helper()
	b, err := os.ReadFile("cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var c cases
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	if len(c.Keys) == 0 || len(c.RequestHashes) == 0 || len(c.Idempotency) == 0 || len(c.Errors) == 0 {
		t.Fatal("cases.json is missing a section")
	}
	return c
}

func TestKeys(t *testing.T) {
	for _, k := range load(t).Keys {
		if got := session.Hash(k.Secret); got != k.Hash || !session.EqualHash(k.Hash, k.Secret) {
			t.Errorf("%s: hash %s, want %s", k.Prefix, got, k.Hash)
		}
		secret, prefix, _, err := session.Generate(k.Marker)
		if err != nil || len(secret) != len(k.Secret) || len(prefix) != len(k.Prefix) || !strings.HasPrefix(secret, k.Marker) {
			t.Errorf("generated %s (%s), want the shape of %s (%s)", secret, prefix, k.Secret, k.Prefix)
		}
	}
}

func TestRequestHash(t *testing.T) {
	for _, r := range load(t).RequestHashes {
		if got := httpx.RequestHash(r.Method, r.Path, r.Query, []byte(r.Body)); got != r.Hash {
			t.Errorf("%s %s?%s: %s, want %s", r.Method, r.Path, r.Query, got, r.Hash)
		}
	}
}

type memIdem map[string]httpx.IdemRecord

func (m memIdem) WithTx(ctx context.Context, fn func(context.Context) error) error { return fn(ctx) }
func (m memIdem) GetIdempotency(_ context.Context, _, key string) (httpx.IdemRecord, bool, error) {
	r, ok := m[key]
	return r, ok, nil
}
func (m memIdem) InsertIdempotency(_ context.Context, r httpx.IdemRecord) error {
	m[r.Key] = r
	return nil
}
func (m memIdem) FinishIdempotency(_ context.Context, _, key string, status int, body string) error {
	r := m[key]
	r.StatusCode, r.ResponseBody = status, body
	m[key] = r
	return nil
}

func TestIdempotency(t *testing.T) {
	st, runs := memIdem{}, 0
	for _, c := range load(t).Idempotency {
		hash := httpx.RequestHash("POST", "/v1/things", "", []byte(c.Body))
		_, status, replayed, err := httpx.Idempotent(context.Background(), st, c.Key, "POST", "/v1/things", hash, 201, func(context.Context) ([]byte, error) {
			runs++
			return []byte(`{}`), nil
		})
		code := ""
		if e, ok := apperr.As(err); ok {
			code, status = e.Code, e.Status
		}
		if status != c.Status || replayed != c.Replayed || code != c.Code || runs != c.Runs {
			t.Errorf("%s: status %d replayed %v code %q runs %d", c.Name, status, replayed, code, runs)
		}
	}
}

func TestErrors(t *testing.T) {
	errs := map[string]error{"mismatch": apperr.IdempotencyMismatch(), "internal": errors.New("secret detail")}
	for _, c := range load(t).Errors {
		w := httptest.NewRecorder()
		httpx.WriteErr(w, errs[c.Name])
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != c.Status || !reflect.DeepEqual(body, c.Body) {
			t.Errorf("%s: %d %v", c.Name, w.Code, body)
		}
	}
}
