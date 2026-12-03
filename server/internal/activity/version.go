package activity

import (
	"regexp"
	"strconv"
	"strings"
)

var versionPattern = regexp.MustCompile(`(?:^|[^0-9A-Za-z.])v?(\d+)\.(\d+)\.(\d+)`)

type semanticVersion struct {
	major, minor, patch int
}

func parseVersion(value string) (semanticVersion, bool) {
	match := versionPattern.FindStringSubmatch(strings.TrimSpace(value))
	if match == nil {
		return semanticVersion{}, false
	}
	major, err1 := strconv.Atoi(match[1])
	minor, err2 := strconv.Atoi(match[2])
	patch, err3 := strconv.Atoi(match[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return semanticVersion{}, false
	}
	return semanticVersion{major: major, minor: minor, patch: patch}, true
}

func versionAtLeast(value string, major, minor, patch int) bool {
	version, ok := parseVersion(value)
	if !ok {
		return false
	}
	if version.major != major {
		return version.major > major
	}
	if version.minor != minor {
		return version.minor > minor
	}
	return version.patch >= patch
}
