//go:build !webdist

package webui

import "io/fs"

var files fs.FS

const built = false
