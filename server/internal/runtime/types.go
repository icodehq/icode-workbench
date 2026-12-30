// Package runtime implements the iCode per-user runtime manager contract:
// version slots, detached process supervision, endpoint/TLS discovery,
// update staging/state, continuity migration and downgrade preparation.
package runtime

import (
	"time"
)

// DaemonProtocolVersion is the frozen session owner core protocol version.
const DaemonProtocolVersion = 1

// ArchitectureVersion identifies the continuity architecture on disk.
const ArchitectureVersion = "continuity-v1"

// ArchitectureMinVersion is the first release that ships this architecture.
// Targets below it are cross-architecture downgrades and require
// downgrade-prepare.
const ArchitectureMinVersion = "0.105.0"

// ProtocolRange is an inclusive protocol version interval.
type ProtocolRange struct {
	Min int `json:"min"`
	Max int `json:"max"`
}

// Component describes one staged runtime artifact.
type Component struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

// Manifest describes an immutable runtime version slot.
type Manifest struct {
	Version        string               `json:"version"`
	APIVersion     string               `json:"apiVersion,omitempty"`
	HostVersion    string               `json:"hostVersion,omitempty"`
	DaemonVersion  string               `json:"daemonVersion,omitempty"`
	APIProtocol    ProtocolRange        `json:"apiProtocol"`
	HostProtocol   ProtocolRange        `json:"hostProtocol"`
	DaemonProtocol ProtocolRange        `json:"daemonProtocol"`
	Components     map[string]Component `json:"components"`
	CreatedAt      time.Time            `json:"createdAt,omitempty"`
}

// Current describes the preferred versions in a runtime root.
type Current struct {
	APIVersion        string    `json:"apiVersion"`
	HostVersion       string    `json:"hostVersion"`
	DaemonVersion     string    `json:"daemonVersion"`
	SupervisorVersion string    `json:"supervisorVersion,omitempty"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

// Pin pins one running process to a version slot.
type Pin struct {
	Role         string    `json:"role"`
	Version      string    `json:"version"`
	PID          int       `json:"pid"`
	ProcessStart string    `json:"processStart"`
	StartedAt    time.Time `json:"startedAt"`
}

// ProcessRecord is the persistent registry entry for a long-lived process.
type ProcessRecord struct {
	Role         string    `json:"role"`
	Version      string    `json:"version"`
	PID          int       `json:"pid"`
	ProcessStart string    `json:"processStart"`
	Endpoint     string    `json:"endpoint,omitempty"`
	HostID       string    `json:"hostId,omitempty"`
	Args         []string  `json:"args,omitempty"`
	StartedAt    time.Time `json:"startedAt"`
	LogPath      string    `json:"logPath,omitempty"`
}

// Endpoint is the durable local API discovery record.
type Endpoint struct {
	Version         string    `json:"version"`
	APIURL          string    `json:"apiUrl"`
	CAPath          string    `json:"caPath"`
	CertFingerprint string    `json:"certFingerprint"`
	AdminTokenPath  string    `json:"adminTokenPath"`
	ManagerSocket   string    `json:"managerSocket,omitempty"`
	HostID          string    `json:"hostId,omitempty"`
	APIPID          int       `json:"apiPid,omitempty"`
	StartedAt       time.Time `json:"startedAt"`
}

// UpdateState is the persisted forced/security update policy.
type UpdateState struct {
	TargetVersion    string    `json:"targetVersion,omitempty"`
	Mandatory        bool      `json:"mandatory,omitempty"`
	Deadline         time.Time `json:"deadline,omitempty"`
	Restricted       bool      `json:"restricted,omitempty"`
	BlockNewSessions bool      `json:"blockNewSessions,omitempty"`
	BlockNewTurns    bool      `json:"blockNewTurns,omitempty"`
	Reason           string    `json:"reason,omitempty"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

// ContinuityImpacted summarizes sessions ended by the one-time migration.
type ContinuityImpacted struct {
	Total          int                 `json:"total"`
	Terminals      int                 `json:"terminals"`
	Chats          int                 `json:"chats"`
	BotChats       int                 `json:"botChats"`
	GroupSeats     int                 `json:"groupSeats"`
	ResumableChats int                 `json:"resumableChats"`
	Sessions       []ContinuitySession `json:"sessions,omitempty"`
}

// ContinuitySession is one affected session in the first-boot summary.
type ContinuitySession struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Kind  string `json:"kind"`
	State string `json:"state"`
}

// ContinuityState is the one-time migration marker and first-boot summary.
type ContinuityState struct {
	Schema              int                `json:"schema"`
	Architecture        string             `json:"architecture"`
	FirstBootAt         time.Time          `json:"firstBootAt"`
	FromVersion         string             `json:"fromVersion"`
	ToVersion           string             `json:"toVersion"`
	MigrationID         string             `json:"migrationId"`
	PreContinuityBackup string             `json:"preContinuityBackup,omitempty"`
	Impacted            ContinuityImpacted `json:"impacted"`
	SummaryShownAt      *time.Time         `json:"summaryShownAt,omitempty"`
	AcknowledgedAt      *time.Time         `json:"acknowledgedAt,omitempty"`
}

// DowngradeManifest records the backup created by downgrade-prepare.
type DowngradeManifest struct {
	PreparedAt      time.Time         `json:"preparedAt"`
	FromVersion     string            `json:"fromVersion"`
	ToVersion       string            `json:"toVersion"`
	BackupDir       string            `json:"backupDir"`
	RestoredFrom    string            `json:"restoredFrom"`
	ManifestSHA256  string            `json:"manifestSha256"`
	Files           map[string]string `json:"files"`
	WorktreeSummary string            `json:"worktreeSummary,omitempty"`
}

// DowngradeState is written to <profile>/downgrade.json once ready.
type DowngradeState struct {
	PreparedAt     time.Time `json:"preparedAt"`
	From           string    `json:"from"`
	To             string    `json:"to"`
	BackupDir      string    `json:"backupDir"`
	RestoredFrom   string    `json:"restoredFrom"`
	ManifestSHA256 string    `json:"manifestSha256"`
}

// Status is the manager's control-plane status view.
type Status struct {
	Version         string           `json:"version,omitempty"`
	RuntimeRoot     string           `json:"runtimeRoot"`
	ProfileDir      string           `json:"profileDir,omitempty"`
	ManagerPID      int              `json:"managerPid"`
	ManagerStart    string           `json:"managerStart,omitempty"`
	Endpoint        *Endpoint        `json:"endpoint,omitempty"`
	Current         *Current         `json:"current,omitempty"`
	Processes       []ProcessRecord  `json:"processes,omitempty"`
	Slots           []SlotStatus     `json:"slots,omitempty"`
	Available       []string         `json:"available,omitempty"`
	Update          *UpdateState     `json:"update,omitempty"`
	Continuity      *ContinuityState `json:"continuity,omitempty"`
	LoginStart      bool             `json:"loginStart"`
	APIHealthy      bool             `json:"apiHealthy"`
	HostOnline      bool             `json:"hostOnline,omitempty"`
	RunningSessions int              `json:"runningSessions,omitempty"`
	DesiredStopped  bool             `json:"desiredStopped,omitempty"`
}

// SlotStatus is one session owner slot visible to the manager.
type SlotStatus struct {
	SlotID       string    `json:"slotId"`
	Version      string    `json:"version"`
	PID          int       `json:"pid"`
	Endpoint     string    `json:"endpoint"`
	ProtocolMin  int       `json:"protocolMin"`
	ProtocolMax  int       `json:"protocolMax"`
	SessionCount int       `json:"sessionCount"`
	Capabilities []string  `json:"capabilities,omitempty"`
	StartedAt    time.Time `json:"startedAt,omitempty"`
}

// RestartImpact describes what an update or manual restart would do.
type RestartImpact struct {
	UI              ImpactAction    `json:"ui"`
	Runtime         ImpactRuntime   `json:"runtime"`
	Host            ImpactHost      `json:"host"`
	Warnings        []string        `json:"warnings,omitempty"`
	Sessions        []ImpactSession `json:"sessions,omitempty"`
	CanApplyNoStop  bool            `json:"canApplyWithoutStopping"`
	RequiresConfirm bool            `json:"requiresConfirmation,omitempty"`
}

// ImpactAction describes a component's update action.
type ImpactAction struct {
	Action              string `json:"action"` // restart|handover|preferred|none
	ExpectedReconnectMS int64  `json:"expectedReconnectMs,omitempty"`
}

// ImpactRuntime lists component versions.
type ImpactRuntime struct {
	Current string `json:"current,omitempty"`
	Staged  string `json:"staged,omitempty"`
	Daemon  string `json:"daemon,omitempty"`
}

// ImpactHost describes the local host upgrade impact.
type ImpactHost struct {
	FromVersion string `json:"fromVersion,omitempty"`
	ToVersion   string `json:"toVersion,omitempty"`
	Action      string `json:"action,omitempty"`
}

// ImpactSession is one live session shown in a restart/impact list.
type ImpactSession struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Kind           string `json:"kind"`
	Harness        string `json:"harness,omitempty"`
	State          string `json:"state"`
	ActivityState  string `json:"activityState,omitempty"`
	TurnActive     bool   `json:"turnActive,omitempty"`
	PendingRequest bool   `json:"pendingRequest,omitempty"`
	BotID          string `json:"botId,omitempty"`
	GroupID        string `json:"groupId,omitempty"`
	PID            int    `json:"pid,omitempty"`
}

// LoginStartSetting is stored in <profile>/settings/runtime.json.
type LoginStartSetting struct {
	LoginStart bool      `json:"loginStart"`
	UpdatedAt  time.Time `json:"updatedAt"`
}
