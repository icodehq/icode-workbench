package protocol

// StorageUsage is the byte breakdown for a host's data directory.
type StorageUsage struct {
	TotalBytes    int64 `json:"totalBytes"`
	HostBytes     int64 `json:"hostBytes"`
	WorktreeBytes int64 `json:"worktreeBytes"`
}

// StorageVolume is one mounted volume a host can offer as a target.
type StorageVolume struct {
	Path       string `json:"path"`
	Label      string `json:"label,omitempty"`
	FreeBytes  int64  `json:"freeBytes"`
	TotalBytes int64  `json:"totalBytes,omitempty"`
}

// StorageOld describes the previous location kept as a backup after a move.
type StorageOld struct {
	DataDir      string `json:"dataDir"`
	WorktreeRoot string `json:"worktreeRoot"`
	SizeBytes    int64  `json:"sizeBytes"`
}

// StorageInfoResult is returned by storage.info.
type StorageInfoResult struct {
	DataDir        string          `json:"dataDir"`
	WorktreeRoot   string          `json:"worktreeRoot"`
	Platform       string          `json:"platform"`
	Usage          StorageUsage    `json:"usage"`
	FreeBytes      int64           `json:"freeBytes"`
	Old            *StorageOld     `json:"old,omitempty"`
	ActiveSessions int             `json:"activeSessions"`
	CanMove        bool            `json:"canMove"`
	Volumes        []StorageVolume `json:"volumes,omitempty"`
}

// StorageMoveParams asks a host to migrate its data to a new directory.
type StorageMoveParams struct {
	DataDir string `json:"dataDir"`
}

// StorageMoveResult reports that the host accepted the move and will restart.
type StorageMoveResult struct {
	DataDir      string `json:"dataDir"`
	WorktreeRoot string `json:"worktreeRoot"`
	Restarting   bool   `json:"restarting"`
}

// StorageCleanupResult reports the bytes removed with the old data.
type StorageCleanupResult struct {
	FreedBytes int64 `json:"freedBytes"`
}
