package host

import "net/http"

// APIWebSocketURL returns the host control WebSocket URL for an API base URL.
// It is used by local bridge transports that proxy a host connection.
func APIWebSocketURL(apiURL string) (string, error) {
	return websocketURL(apiURL)
}

// NewHTTPClient builds the HTTP client used for API enrollment and WebSocket
// dialing, optionally trusting an extra CA certificate.
func NewHTTPClient(caFile string) (*http.Client, error) {
	return newHTTPClient(caFile)
}
