package provider

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
)

const generatedMarker = ".icode-generated"

type markerDocument struct {
	ManagedBy  string `json:"managedBy"`
	ProviderID string `json:"providerId"`
	Scope      string `json:"scope,omitempty"`
}

func lookupEnvValue(env []string, key string) string {
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if runtime.GOOS == "windows" {
			if strings.EqualFold(name, key) {
				return value
			}
			continue
		}
		if name == key {
			return value
		}
	}
	return ""
}

func resolveSeedSource(source seedSource, homeDir string, env []string) (string, bool) {
	if source.env != "" {
		if value := lookupEnvValue(env, source.env); value != "" && filepath.IsAbs(value) {
			segments := append([]string{value}, source.envSegments...)
			candidate := filepath.Join(segments...)
			if _, err := os.Stat(candidate); err == nil {
				return candidate, true
			}
		}
	}
	if homeDir != "" {
		for _, segments := range source.homePaths {
			candidate := filepath.Join(append([]string{homeDir}, segments...)...)
			if _, err := os.Stat(candidate); err == nil {
				return candidate, true
			}
		}
	}
	return "", false
}

func sourceInsideHome(source, home string) bool {
	absolute, err := filepath.Abs(source)
	if err != nil {
		return true
	}
	if resolved, err := filepath.EvalSymlinks(absolute); err == nil {
		absolute = resolved
	}
	return containedUnder(home, absolute)
}

func readSeedFile(path string) ([]byte, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxSeedFileBytes {
		return nil, false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, false
	}
	return data, true
}

func mergeModelsJSON(seed, generated []byte) ([]byte, bool) {
	normalized := normalizeJSONC(seed)
	var seedValue any
	if err := json.Unmarshal(normalized, &seedValue); err != nil {
		return nil, false
	}
	var generatedValue any
	if err := json.Unmarshal(generated, &generatedValue); err != nil {
		return nil, false
	}
	merged := mergeValue(seedValue, generatedValue)
	data, err := marshalJSON(merged, true)
	if err != nil {
		return nil, false
	}
	return data, true
}

func mergeValue(base, generated any) any {
	switch generatedValue := generated.(type) {
	case map[string]any:
		baseMap, ok := base.(map[string]any)
		if !ok {
			return generated
		}
		out := make(map[string]any, len(baseMap)+len(generatedValue))
		for key, value := range baseMap {
			out[key] = value
		}
		for key, value := range generatedValue {
			if existing, ok := out[key]; ok {
				out[key] = mergeValue(existing, value)
			} else {
				out[key] = value
			}
		}
		return out

	case []any:
		baseList, ok := base.([]any)
		if !ok {
			return generated
		}
		out := append([]any(nil), baseList...)
		for _, item := range generatedValue {
			key := arrayItemKey(item)
			index := -1
			if key != "" {
				for i, existing := range out {
					if arrayItemKey(existing) == key {
						index = i
						break
					}
				}
			}
			if index >= 0 {
				out[index] = item
			} else if !containsDeepEqual(out, item) {
				out = append(out, item)
			}
		}
		return out

	default:
		return generated
	}
}

func arrayItemKey(value any) string {
	record, ok := value.(map[string]any)
	if !ok {
		return ""
	}
	if id, ok := record["id"].(string); ok && id != "" {
		return id
	}
	if name, ok := record["name"].(string); ok {
		return name
	}
	return ""
}

func containsDeepEqual(list []any, item any) bool {
	for _, existing := range list {
		if reflect.DeepEqual(existing, item) {
			return true
		}
	}
	return false
}

func writeMarker(home, providerID string) error {
	return writeMarkerScope(home, providerID, "")
}

func writeMarkerScope(home, providerID, scope string) error {
	data, err := json.Marshal(markerDocument{ManagedBy: "icode", ProviderID: providerID, Scope: scope})
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(home, generatedMarker), data, 0o600)
}

func readMarker(home string) (string, bool) {
	marker, ok := readMarkerDocument(home)
	if !ok {
		return "", false
	}
	return marker.ProviderID, true
}

func readMarkerDocument(home string) (markerDocument, bool) {
	data, err := os.ReadFile(filepath.Join(home, generatedMarker))
	if err != nil {
		return markerDocument{}, false
	}
	var marker markerDocument
	if err := json.Unmarshal(data, &marker); err != nil {
		return markerDocument{}, false
	}
	if marker.ManagedBy != "icode" || marker.ProviderID == "" {
		return markerDocument{}, false
	}
	return marker, true
}
