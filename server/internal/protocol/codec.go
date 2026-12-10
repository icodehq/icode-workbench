package protocol

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
)

// Encode marshals a value and enforces the control-frame budget.
func Encode(value any) ([]byte, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if len(data) > MaxControlBytes {
		return nil, fmt.Errorf("protocol: encoded value exceeds %d bytes", MaxControlBytes)
	}
	return data, nil
}

// Decode unmarshals a control value and enforces the control-frame budget.
func Decode(data []byte, value any) error {
	if len(data) > MaxControlBytes {
		return fmt.Errorf("protocol: encoded value exceeds %d bytes", MaxControlBytes)
	}
	return json.Unmarshal(data, value)
}

// EncodeBase64 encodes raw bytes for JSON transport.
func EncodeBase64(data []byte) string {
	return base64.StdEncoding.EncodeToString(data)
}

// DecodeBase64 decodes a JSON base64 value and enforces max decoded bytes.
func DecodeBase64(value string, max int) ([]byte, error) {
	// DecodedLen does not account for base64 padding and can overestimate the
	// decoded size by up to two bytes. Allow that slack, then enforce the real
	// limit after decoding.
	if max > 0 && base64.StdEncoding.DecodedLen(len(value)) > max+2 {
		return nil, fmt.Errorf("protocol: decoded value exceeds %d bytes", max)
	}
	data, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		return nil, fmt.Errorf("protocol: invalid base64: %w", err)
	}
	if max > 0 && len(data) > max {
		return nil, fmt.Errorf("protocol: decoded value exceeds %d bytes", max)
	}
	return data, nil
}
