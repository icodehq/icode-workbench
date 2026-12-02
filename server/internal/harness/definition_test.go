package harness

import "testing"

func TestValidateDefinition(t *testing.T) {
	valid := []Definition{
		{ID: "x", Label: "X", Executable: "x"},
	}
	for _, def := range valid {
		if err := validateDefinition(def); err != nil {
			t.Errorf("validateDefinition(%+v) = %v, want nil", def, err)
		}
	}

	invalid := []Definition{
		{},
		{ID: "x"},
		{ID: "x", Executable: "x", Aliases: []string{"a\x00b"}},
		{ID: "x", Executable: "x", Requires: []string{"a\x00b"}},
		{ID: "x", Executable: "x", LaunchArgs: []string{"a\x00b"}},
		{ID: "x", Executable: "x", SearchAliases: []string{"a\x00b"}},
		{ID: "x", Executable: "x", ResumeArgs: []string{"a\x00b"}},
		{ID: "x", Executable: "x", FallbackArgs: []string{"a\x00b"}},
	}
	for _, def := range invalid {
		if err := validateDefinition(def); err == nil {
			t.Errorf("validateDefinition(%+v) = nil, want error", def)
		}
	}
}
