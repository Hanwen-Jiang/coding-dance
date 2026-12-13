package transport

import (
	"crypto/tls"
	"os"
	"path/filepath"
	"testing"
)

func TestTLSSettings(t *testing.T) {
	t.Setenv("CD_TEST_TLS", "")
	t.Setenv("CD_TEST_CA_FILE", "")
	if cfg, err := ClientTLS("CD_TEST"); cfg != nil || err != nil {
		t.Fatalf("unexpected defaults: %#v %v", cfg, err)
	}
	t.Setenv("CD_TEST_TLS", "1")
	cfg, err := ClientTLS("CD_TEST")
	if err != nil || cfg == nil || cfg.MinVersion < tls.VersionTLS12 || cfg.InsecureSkipVerify {
		t.Fatal("invalid verified client", err)
	}
	path := filepath.Join(t.TempDir(), "invalid.pem")
	if err := os.WriteFile(path, []byte("invalid fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CD_TEST_CA_FILE", path)
	for _, v := range []string{"0", "1", "", "other"} {
		t.Setenv("CD_TEST_TLS", v)
		if cfg, err := ClientTLS("CD_TEST"); err == nil || cfg != nil {
			t.Fatal("bad CA or options accepted")
		}
	}
}
