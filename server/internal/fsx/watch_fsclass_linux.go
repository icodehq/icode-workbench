//go:build linux

package fsx

import (
	"os"
	"strings"
)

var readMountInfo = func() ([]byte, error) {
	return os.ReadFile("/proc/self/mountinfo")
}

// autoNativeOK reports whether Auto may use inotify for abs. Network and
// FUSE/9p mounts (WSL DrvFs) do not deliver reliable events, so they poll.
func autoNativeOK(abs, _ string) bool {
	data, err := readMountInfo()
	if err != nil {
		return true
	}
	best := ""
	fstype := ""
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 7 {
			continue
		}
		separator := -1
		for i, field := range fields {
			if field == "-" {
				separator = i
				break
			}
		}
		if separator < 0 || separator+1 >= len(fields) {
			continue
		}
		mountPoint := unescapeMountPoint(fields[4])
		if !mountContains(mountPoint, abs) || len(mountPoint) <= len(best) {
			continue
		}
		best = mountPoint
		fstype = fields[separator+1]
	}
	switch fstype {
	case "9p", "drvfs", "lxfs", "volfs", "virtiofs", "cifs", "smbfs", "smb3",
		"nfs", "nfs4", "fuse", "fuseblk", "ceph", "afs", "vboxsf", "prl_fs":
		return false
	}
	return !strings.HasPrefix(fstype, "fuse.")
}

func mountContains(mountPoint, abs string) bool {
	if mountPoint == "/" {
		return strings.HasPrefix(abs, "/")
	}
	return abs == mountPoint || strings.HasPrefix(abs, mountPoint+"/")
}

func unescapeMountPoint(path string) string {
	replacer := strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)
	return replacer.Replace(path)
}
