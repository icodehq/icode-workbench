//go:build webdist

package webui

import (
	"embed"
	"io/fs"
)

//go:embed dist
var dist embed.FS

var files, _ = fs.Sub(dist, "dist")

const built = true
