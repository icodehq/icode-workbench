package runtime

import (
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/localcert"
)

type apiPortFile struct {
	Port int `json:"port"`
}

// EnsureLocalTLS creates or reuses the loopback CA/server certificate.
func EnsureLocalTLS(profileDir string) (localcert.Paths, string, error) {
	tlsDir := filepath.Join(profileDir, "tls")
	paths, err := localcert.Ensure(tlsDir)
	if err != nil {
		return paths, "", err
	}
	data, err := os.ReadFile(paths.Cert)
	if err != nil {
		return paths, "", err
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return paths, "", errors.New("runtime: invalid TLS certificate PEM")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return paths, "", err
	}
	fp := sha256.Sum256(cert.Raw)
	return paths, hex.EncodeToString(fp[:]), nil
}

// AllocateAPIPort returns the persisted API port when it is free, else a new
// loopback port. The choice is persisted in state/api-port.json.
func AllocateAPIPort(paths Paths, preferred int) (int, error) {
	var persisted apiPortFile
	if preferred <= 0 && ReadJSON(paths.APIPortFile(), &persisted) == nil {
		preferred = persisted.Port
	}
	if preferred > 0 && portFree(preferred) {
		_ = WriteJSONAtomic(paths.APIPortFile(), apiPortFile{Port: preferred})
		return preferred, nil
	}
	// Try a fresh free port.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	if err := WriteJSONAtomic(paths.APIPortFile(), apiPortFile{Port: port}); err != nil {
		return 0, err
	}
	return port, nil
}

func portFree(port int) bool {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

// WriteEndpoint persists the runtime discovery record.
func WriteEndpoint(paths Paths, endpoint Endpoint) error {
	if endpoint.StartedAt.IsZero() {
		endpoint.StartedAt = NowUTC()
	}
	if endpoint.AdminTokenPath == "" {
		endpoint.AdminTokenPath = filepath.Join(paths.ProfileDir, "admin.token")
	}
	return WriteJSONAtomic(paths.EndpointFile(), endpoint)
}

func ReadEndpoint(paths Paths) (*Endpoint, error) {
	var endpoint Endpoint
	if err := ReadJSON(paths.EndpointFile(), &endpoint); err != nil {
		return nil, err
	}
	return &endpoint, nil
}

// RefreshEndpointHost updates hostId from the host identity file once known.
func RefreshEndpointHost(paths Paths) {
	endpoint, err := ReadEndpoint(paths)
	if err != nil {
		return
	}
	if hostID := readHostID(filepath.Join(paths.HostDataDir, "host.json")); hostID != "" && endpoint.HostID != hostID {
		endpoint.HostID = hostID
		_ = WriteEndpoint(paths, *endpoint)
	}
}

func readHostID(path string) string {
	type identity struct {
		HostID string `json:"hostId"`
	}
	var id identity
	if ReadJSON(path, &id) != nil {
		return ""
	}
	return strings.TrimSpace(id.HostID)
}

// APIURLFromPort builds the loopback TLS URL.
func APIURLFromPort(port int) string { return "https://127.0.0.1:" + strconv.Itoa(port) }

func (p Paths) ReadAdminToken() (string, error) {
	data, err := os.ReadFile(filepath.Join(p.ProfileDir, "admin.token"))
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", errors.New("runtime: admin token is empty")
	}
	return token, nil
}

// EndpointExpired reports whether an endpoint record refers to a dead API.
func EndpointExpired(endpoint *Endpoint) bool {
	if endpoint == nil || endpoint.APIPID <= 0 {
		return true
	}
	return !ProcessAlive(endpoint.APIPID, "")
}

var _ = time.Now
