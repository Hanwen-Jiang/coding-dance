// Package transport configures verified client TLS for shared infrastructure.
package transport

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"os"
	"strings"
)

// ClientTLS returns nil for explicit plaintext development setups. A supplied
// CA always opts in to TLS. Broker-specific hostnames are filled by the dialer.
func ClientTLS(prefix string) (*tls.Config, error) {
	flag := strings.TrimSpace(os.Getenv(prefix + "_TLS"))
	path := strings.TrimSpace(os.Getenv(prefix + "_CA_FILE"))
	switch flag {
	case "0", "":
		if path == "" {
			return nil, nil
		}
		if flag == "0" {
			return nil, fmt.Errorf("%s_CA_FILE conflicts with disabled TLS", prefix)
		}
	case "1":
	default:
		return nil, fmt.Errorf("%s_TLS must be 0 or 1", prefix)
	}
	c := &tls.Config{MinVersion: tls.VersionTLS12}
	if path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("read %s_CA_FILE: %w", prefix, err)
		}
		c.RootCAs = x509.NewCertPool()
		if !c.RootCAs.AppendCertsFromPEM(data) {
			return nil, fmt.Errorf("invalid %s_CA_FILE", prefix)
		}
	}
	return c, nil
}
