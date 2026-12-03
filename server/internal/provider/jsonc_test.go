package provider

import (
	"encoding/json"
	"testing"
)

func TestNormalizeJSONC(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{
			name: "bom comments trailing commas",
			in:   "\xEF\xBB\xBF{ // line\n \"a\": 1, /* block */ \"b\": [2,3,], }",
			want: "{ \n \"a\": 1,   \"b\": [2,3] }",
		},
		{
			name: "comment markers inside strings",
			in:   `{"url":"https://example.com//path","text":"/* not a comment */"}`,
			want: `{"url":"https://example.com//path","text":"/* not a comment */"}`,
		},
		{
			name: "escaped quote",
			in:   `{"text":"a \" // b"}`,
			want: `{"text":"a \" // b"}`,
		},
		{
			name: "trailing comma with whitespace",
			in:   `{"a":[1,2 , ]}`,
			want: `{"a":[1,2  ]}`,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := string(normalizeJSONC([]byte(tc.in)))
			if got != tc.want {
				t.Fatalf("normalizeJSONC() = %q, want %q", got, tc.want)
			}
			var value any
			if err := json.Unmarshal([]byte(got), &value); err != nil {
				t.Fatalf("normalized output is not JSON: %v", err)
			}
		})
	}
}

func TestNormalizeJSONCInvalid(t *testing.T) {
	normalized := string(normalizeJSONC([]byte(`{bad`)))
	var value any
	if err := json.Unmarshal([]byte(normalized), &value); err == nil {
		t.Fatal("invalid JSONC became valid JSON unexpectedly")
	}
}
