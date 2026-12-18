package api

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/localcert"
	"github.com/icodehq/icode-workbench/server/internal/protocol"
)

func mobileTestTLS(t *testing.T) (*tls.Config, string) {
	t.Helper()
	paths, err := localcert.Ensure(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := tls.LoadX509KeyPair(paths.Cert, paths.Key)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(certificate.Certificate[0])
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{certificate}}, "sha256:" + hex.EncodeToString(sum[:])
}

func decodeAdminJSON(t *testing.T, status int, body []byte, target any) {
	t.Helper()
	if status != http.StatusOK {
		t.Fatalf("status = %d body = %s", status, body)
	}
	if err := json.Unmarshal(body, target); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
}

func TestMobilePairingAndDeviceAuth(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	tlsConfig, fingerprint := mobileTestTLS(t)
	dataDir := t.TempDir()
	app, err := New(Options{
		DataDir: dataDir, MasterKey: bytes.Repeat([]byte{7}, 32), AdminToken: "admin_test",
		Now: func() time.Time { return now }, MobileListen: "127.0.0.1:0", MobileTLS: tlsConfig,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	control := httptest.NewServer(app.Handler())
	t.Cleanup(control.Close)

	status, body := adminDo(t, control, http.MethodGet, "/v1/mobile/status", nil)
	var mobileStatus MobileStatus
	decodeAdminJSON(t, status, body, &mobileStatus)
	if mobileStatus.Enabled || mobileStatus.Listening {
		t.Fatalf("initially enabled: %+v", mobileStatus)
	}
	if mobileStatus.Fingerprint != fingerprint {
		t.Fatalf("fingerprint = %q want %q", mobileStatus.Fingerprint, fingerprint)
	}

	status, _ = adminDo(t, control, http.MethodPost, "/v1/mobile/pairing", nil)
	if status != http.StatusConflict {
		t.Fatalf("pairing while disabled = %d", status)
	}

	status, body = adminDo(t, control, http.MethodPost, "/v1/mobile/enable", nil)
	decodeAdminJSON(t, status, body, &mobileStatus)
	if !mobileStatus.Enabled || !mobileStatus.Listening || mobileStatus.Port == 0 {
		t.Fatalf("enabled status = %+v", mobileStatus)
	}
	if len(mobileStatus.Endpoints) == 0 {
		t.Fatalf("no mobile endpoints: %+v", mobileStatus)
	}
	for _, endpoint := range mobileStatus.Endpoints {
		if !strings.HasPrefix(endpoint.URL, "https://127.0.0.1:") {
			t.Fatalf("unexpected endpoint %+v", endpoint)
		}
	}

	status, body = adminDo(t, control, http.MethodPost, "/v1/mobile/pairing", nil)
	var pairingResponse struct {
		Pairing MobilePairing `json:"pairing"`
	}
	decodeAdminJSON(t, status, body, &pairingResponse)
	pairing := pairingResponse.Pairing
	ticket := pairingTicket(t, pairing.Payload)
	if pairing.Payload == "" || ticket == "" {
		t.Fatalf("pairing = %+v", pairing)
	}
	if !strings.HasPrefix(pairing.QRDataURL, "data:image/png;base64,") {
		t.Fatalf("qr data url = %.40q", pairing.QRDataURL)
	}
	if pairing.Fingerprint != fingerprint {
		t.Fatalf("pairing fingerprint = %q", pairing.Fingerprint)
	}

	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	proof := ed25519.Sign(privateKey, mobilePairProofMessage(ticket))
	claimBody := map[string]string{
		"ticket":     ticket,
		"deviceName": "Oliver's iPhone",
		"platform":   "ios",
		"appVersion": "0.1.0",
		"publicKey":  base64.StdEncoding.EncodeToString(publicKey),
		"proof":      base64.StdEncoding.EncodeToString(proof),
	}
	mobileClient := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}} //nolint:gosec
	mobileBase := strings.TrimRight(mobileStatus.Endpoints[0].URL, "/")
	claim := postMobileJSON(t, mobileClient, mobileBase+"/m/pair/claim", claimBody)
	if claim.TLS == nil || len(claim.TLS.PeerCertificates) == 0 {
		t.Fatal("mobile claim did not use TLS")
	}
	certHash := sha256.Sum256(claim.TLS.PeerCertificates[0].Raw)
	if "sha256:"+hex.EncodeToString(certHash[:]) != fingerprint {
		t.Fatal("mobile listener fingerprint mismatch")
	}
	var claimResult struct {
		DeviceID    string `json:"deviceId"`
		DeviceToken string `json:"deviceToken"`
		InstanceID  string `json:"instanceId"`
		APIVersion  int    `json:"apiVersion"`
	}
	if claim.StatusCode != http.StatusOK {
		t.Fatalf("claim = %d %s", claim.StatusCode, claim.Body)
	}
	if err := json.Unmarshal(claim.Body, &claimResult); err != nil || claimResult.DeviceToken == "" || claimResult.DeviceID == "" {
		t.Fatalf("claim response = %s", claim.Body)
	}
	if !strings.HasPrefix(claimResult.DeviceToken, "mdt_") || !strings.HasPrefix(claimResult.InstanceID, "ins_") {
		t.Fatalf("claim result = %+v", claimResult)
	}

	// A pairing ticket is single-use.
	replay := postMobileJSON(t, mobileClient, mobileBase+"/m/pair/claim", claimBody)
	if replay.StatusCode != http.StatusUnauthorized {
		t.Fatalf("replayed claim = %d %s", replay.StatusCode, replay.Body)
	}

	// The device token reaches the mobile read API but not the control admin API.
	req, _ := http.NewRequest(http.MethodGet, mobileBase+"/m/v1/hosts", nil)
	req.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
	hostsResp, err := mobileClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	hostsBody, _ := io.ReadAll(hostsResp.Body)
	hostsResp.Body.Close()
	if hostsResp.StatusCode != http.StatusOK || !strings.Contains(string(hostsBody), `"hosts"`) {
		t.Fatalf("mobile hosts = %d %s", hostsResp.StatusCode, hostsBody)
	}
	meReq, _ := http.NewRequest(http.MethodGet, mobileBase+"/m/v1/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
	meResp, err := mobileClient.Do(meReq)
	if err != nil {
		t.Fatal(err)
	}
	meBody, _ := io.ReadAll(meResp.Body)
	meResp.Body.Close()
	if meResp.StatusCode != http.StatusOK || !strings.Contains(string(meBody), claimResult.DeviceID) || !strings.Contains(string(meBody), "apiVersion") {
		t.Fatalf("mobile me = %d %s", meResp.StatusCode, meBody)
	}
	req, _ = http.NewRequest(http.MethodGet, mobileBase+"/m/v1/hosts", nil)
	req.Header.Set("Authorization", "Bearer admin_test")
	unauthResp, err := mobileClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("admin token on mobile API = %d", unauthResp.StatusCode)
	}
	status, _ = adminDo(t, control, http.MethodGet, "/v1/mobile/status", nil)
	// Mobile tokens must not authenticate control-plane admin endpoints.
	req, _ = http.NewRequest(http.MethodGet, control.URL+"/v1/mobile/status", nil)
	req.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
	controlResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	controlResp.Body.Close()
	if controlResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("mobile token on control API = %d", controlResp.StatusCode)
	}
	_ = status

	status, body = adminDo(t, control, http.MethodGet, "/v1/mobile/devices", nil)
	var devicesResponse struct {
		Devices []MobileDeviceInfo `json:"devices"`
	}
	decodeAdminJSON(t, status, body, &devicesResponse)
	if len(devicesResponse.Devices) != 1 || devicesResponse.Devices[0].ID != claimResult.DeviceID {
		t.Fatalf("devices = %+v", devicesResponse.Devices)
	}
	status, body = adminDo(t, control, http.MethodPatch, "/v1/mobile/devices/"+claimResult.DeviceID, map[string]string{"name": "Work iPhone"})
	var renamed struct {
		Device MobileDeviceInfo `json:"device"`
	}
	decodeAdminJSON(t, status, body, &renamed)
	if renamed.Device.Name != "Work iPhone" {
		t.Fatalf("renamed = %+v", renamed.Device)
	}

	status, body = adminDo(t, control, http.MethodDelete, "/v1/mobile/devices/"+claimResult.DeviceID, nil)
	if status != http.StatusOK {
		t.Fatalf("revoke = %d %s", status, body)
	}
	req, _ = http.NewRequest(http.MethodGet, mobileBase+"/m/v1/hosts", nil)
	req.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
	revokedResp, err := mobileClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	revokedBody, _ := io.ReadAll(revokedResp.Body)
	revokedResp.Body.Close()
	if revokedResp.StatusCode != http.StatusUnauthorized || !strings.Contains(string(revokedBody), "device_revoked") {
		t.Fatalf("revoked token = %d %s", revokedResp.StatusCode, revokedBody)
	}
	// Admin routes are not mounted on the mobile listener.
	req, _ = http.NewRequest(http.MethodGet, mobileBase+"/m/v1/mobile/status", nil)
	req.Header.Set("Authorization", "Bearer admin_test")
	notMounted, err := mobileClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	notMounted.Body.Close()
	if notMounted.StatusCode != http.StatusNotFound {
		t.Fatalf("mobile admin route = %d", notMounted.StatusCode)
	}

	// Expired pairing tickets are rejected and disable closes the listener.
	status, body = adminDo(t, control, http.MethodPost, "/v1/mobile/pairing", nil)
	decodeAdminJSON(t, status, body, &pairingResponse)
	now = now.Add(mobilePairingTTL + time.Second)
	expiredClaim := postMobileJSON(t, mobileClient, mobileBase+"/m/pair/claim", map[string]string{
		"ticket":     pairingTicket(t, pairingResponse.Pairing.Payload),
		"deviceName": "Expired iPhone",
		"platform":   "ios",
		"publicKey":  base64.StdEncoding.EncodeToString(publicKey),
		"proof":      base64.StdEncoding.EncodeToString(proof),
	})
	if expiredClaim.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired claim = %d %s", expiredClaim.StatusCode, expiredClaim.Body)
	}
	status, body = adminDo(t, control, http.MethodPost, "/v1/mobile/disable", nil)
	decodeAdminJSON(t, status, body, &mobileStatus)
	if mobileStatus.Enabled || mobileStatus.Listening {
		t.Fatalf("after disable = %+v", mobileStatus)
	}
}

type mobileHTTPResponse struct {
	StatusCode int
	Body       []byte
	TLS        *tls.ConnectionState
}

func pairingTicket(t *testing.T, payload string) string {
	t.Helper()
	var decoded struct {
		Ticket string `json:"t"`
	}
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		t.Fatalf("pairing payload: %v (%s)", err, payload)
	}
	return decoded.Ticket
}

func postMobileJSON(t *testing.T, client *http.Client, url string, value any) mobileHTTPResponse {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Post(url, "application/json", bytes.NewReader(data))
	if err != nil {
		t.Fatalf("post %s: %v", url, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return mobileHTTPResponse{StatusCode: resp.StatusCode, Body: body, TLS: resp.TLS}
}

func TestMobileEnabledPersistsAcrossRestart(t *testing.T) {
	tlsConfig, _ := mobileTestTLS(t)
	dataDir := t.TempDir()
	app, err := New(Options{
		DataDir: dataDir, AdminToken: "admin_test",
		MobileListen: "127.0.0.1:0", MobileTLS: tlsConfig,
	})
	if err != nil {
		t.Fatal(err)
	}
	control := httptest.NewServer(app.Handler())
	status, body := adminDo(t, control, http.MethodPost, "/v1/mobile/enable", nil)
	if status != http.StatusOK {
		t.Fatalf("enable = %d %s", status, body)
	}
	control.Close()
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}

	restarted, err := New(Options{
		DataDir: dataDir, AdminToken: "admin_test",
		MobileListen: "127.0.0.1:0", MobileTLS: tlsConfig,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restarted.Close() })
	if err := restarted.StartMobile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if restarted.mobile == nil || !restarted.mobile.listening() {
		t.Fatal("mobile listener did not restart")
	}
}

func TestMobileChatAndAttentionRoutes(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	tlsConfig, _ := mobileTestTLS(t)
	app, err := New(Options{
		DataDir: t.TempDir(), MasterKey: bytes.Repeat([]byte{7}, 32), AdminToken: "admin_test",
		Now: func() time.Time { return now }, MobileListen: "127.0.0.1:0", MobileTLS: tlsConfig,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = app.Close() })
	control := httptest.NewServer(app.Handler())
	t.Cleanup(control.Close)

	status, body := adminDo(t, control, http.MethodPost, "/v1/mobile/enable", nil)
	var mobileStatus MobileStatus
	decodeAdminJSON(t, status, body, &mobileStatus)
	status, body = adminDo(t, control, http.MethodPost, "/v1/mobile/pairing", nil)
	var pairingResponse struct {
		Pairing MobilePairing `json:"pairing"`
	}
	decodeAdminJSON(t, status, body, &pairingResponse)
	ticket := pairingTicket(t, pairingResponse.Pairing.Payload)
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	proof := ed25519.Sign(privateKey, mobilePairProofMessage(ticket))
	mobileClient := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}} //nolint:gosec
	mobileBase := strings.TrimRight(mobileStatus.Endpoints[0].URL, "/")
	claim := postMobileJSON(t, mobileClient, mobileBase+"/m/pair/claim", map[string]string{
		"ticket":     ticket,
		"deviceName": "Test iPhone",
		"platform":   "ios",
		"appVersion": "0.1.0",
		"publicKey":  base64.StdEncoding.EncodeToString(publicKey),
		"proof":      base64.StdEncoding.EncodeToString(proof),
	})
	if claim.StatusCode != http.StatusOK {
		t.Fatalf("claim = %d %s", claim.StatusCode, claim.Body)
	}
	var claimResult struct {
		DeviceToken string `json:"deviceToken"`
	}
	if err := json.Unmarshal(claim.Body, &claimResult); err != nil || claimResult.DeviceToken == "" {
		t.Fatalf("claim = %s", claim.Body)
	}

	hostID, hostToken := enrollHost(t, control)
	prompted := make(chan protocol.SessionPromptParams, 1)
	decision := make(chan string, 1)
	answers := make(chan []string, 1)
	cancelled := make(chan string, 1)
	uploaded := make(chan protocol.SessionAttachmentUploadParams, 1)
	wsURL := "ws" + strings.TrimPrefix(control.URL, "http") + "/v1/host/connect"
	conn, err := protocol.Dial(context.Background(), wsURL,
		http.Header{"Authorization": []string{"Bearer " + hostToken}}, protocol.Options{
			Handler: func(_ context.Context, method string, params json.RawMessage) (any, error) {
				switch method {
				case protocol.MethodSessionPrompt:
					var request protocol.SessionPromptParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					prompted <- request
					return protocol.SessionPromptResult{TurnID: "trn_1"}, nil
				case protocol.MethodSessionRespondPermission:
					var request protocol.SessionRespondPermissionParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					decision <- request.Decision
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionRespondQuestion:
					var request protocol.SessionRespondQuestionParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					answers <- request.Answers
					return map[string]any{"ok": true}, nil
				case protocol.MethodSessionQueue:
					return protocol.SessionQueueResult{QueueID: "que_1"}, nil
				case protocol.MethodSessionQueueList:
					return protocol.SessionQueueListResult{Queue: []protocol.ChatQueueItemSnapshot{{
						QueueID: "que_1", Position: 1, Text: "later",
					}}}, nil
				case protocol.MethodSessionCancelTurn:
					var request protocol.SessionCancelTurnParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					cancelled <- request.TurnID
					return map[string]any{}, nil
				case protocol.MethodSessionUploadAttachment:
					var request protocol.SessionAttachmentUploadParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					uploaded <- request
					return protocol.SessionAttachmentUploadResult{Attachment: protocol.ChatAttachmentSnapshot{
						AttachmentID: "att_1", Name: request.Name, Mime: request.Mime, Size: 3,
					}}, nil
				case protocol.MethodSessionAttachmentPreview:
					return protocol.SessionAttachmentPreviewResult{
						Mime: "image/png", DataB64: protocol.EncodeBase64([]byte("png")),
					}, nil
				case protocol.MethodFileList:
					var request protocol.FileListParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.WorktreeID != "wt_1" || request.Path != "src" {
						return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "unexpected file list params"}
					}
					return protocol.FileListing{
						Path: request.Path,
						Entries: []protocol.FileEntry{{
							Name: "a.ts", Path: "src/a.ts", Kind: "file",
						}},
						Truncated: false,
					}, nil
				case protocol.MethodFileIndex:
					var request protocol.FileIndexParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.WorktreeID != "wt_1" || request.Query != "a" {
						return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "unexpected file index params"}
					}
					return protocol.FileIndexResult{Paths: []string{"src/a.ts"}, Truncated: false}, nil
				case protocol.MethodFileRead:
					var request protocol.FileReadParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.WorktreeID != "wt_1" || request.Path != "src/a.ts" {
						return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "unexpected file read params"}
					}
					return protocol.FileContent{Path: request.Path, Data: "hello", Size: 5}, nil
				case protocol.MethodGitStatus:
					var request protocol.GitStatusParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.WorktreeID != "wt_1" || !request.IncludeStats {
						return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "unexpected git status params"}
					}
					return protocol.GitStatusResult{
						Branch: "main",
						Staged: []protocol.GitStatusEntry{}, Unstaged: []protocol.GitStatusEntry{
							{Path: "src/a.ts", Code: "M", Area: "unstaged", Status: "modified"},
						},
						Untracked: []protocol.GitStatusEntry{}, Conflicted: []protocol.GitStatusEntry{},
					}, nil
				case protocol.MethodGitDiff:
					var request protocol.GitDiffParams
					if err := protocol.Decode(params, &request); err != nil {
						return nil, err
					}
					if request.WorktreeID != "wt_1" || request.Path != "src/a.ts" || request.Scope != "unstaged" {
						return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "unexpected git diff params"}
					}
					return protocol.GitDiffResult{Patch: "@@ -1 +1 @@\n-a\n+b"}, nil
				case protocol.MethodSessionRead:
					return protocol.SessionReadResult{Cleared: true}, nil
				case protocol.MethodSessionAcknowledge:
					return protocol.SessionSnapshot{ID: "ses_1", WorktreeID: "wt_1", AttentionAcked: true}, nil
				default:
					return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: "method not found"}
				}
			},
		})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := conn.Call(ctx, protocol.MethodHostHello, protocol.HostHello{
		ProtocolVersion: protocol.Version, HostID: hostID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	mobileDo := func(method, path string, value any) (int, []byte) {
		t.Helper()
		var reader io.Reader
		if value != nil {
			data, err := json.Marshal(value)
			if err != nil {
				t.Fatal(err)
			}
			reader = bytes.NewReader(data)
		}
		req, err := http.NewRequest(method, mobileBase+path, reader)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
		if value != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := mobileClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, data
	}

	base := "/m/v1/hosts/" + hostID + "/sessions/ses_1"
	status, body = mobileDo(http.MethodPost, base+"/prompt", map[string]any{
		"text": "Ship it", "attachments": []string{"att_1"}, "delivery": "queue-if-active",
	})
	if status != http.StatusOK {
		t.Fatalf("prompt = %d %s", status, body)
	}
	select {
	case request := <-prompted:
		if request.SessionID != "ses_1" || request.Input.Text != "Ship it" ||
			request.Input.Delivery != "queue-if-active" || len(request.Input.Attachments) != 1 {
			t.Fatalf("prompt params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("prompt was not forwarded")
	}

	if status, body = mobileDo(http.MethodPost, base+"/permissions", map[string]string{
		"requestId": "req_1", "decision": "always",
	}); status != http.StatusOK {
		t.Fatalf("permission = %d %s", status, body)
	}
	if got := <-decision; got != "always" {
		t.Fatalf("decision = %q", got)
	}

	if status, body = mobileDo(http.MethodPost, base+"/questions", map[string]any{
		"requestId": "req_2", "answers": []string{"main"},
	}); status != http.StatusOK {
		t.Fatalf("question = %d %s", status, body)
	}
	if got := <-answers; len(got) != 1 || got[0] != "main" {
		t.Fatalf("answers = %v", got)
	}

	if status, body = mobileDo(http.MethodPost, base+"/queue", map[string]any{
		"text": "Follow up",
	}); status != http.StatusOK {
		t.Fatalf("queue = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodGet, base+"/queue", nil); status != http.StatusOK || !strings.Contains(string(body), "que_1") {
		t.Fatalf("queue list = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, base+"/turns/trn_1/cancel", nil); status != http.StatusOK {
		t.Fatalf("cancel = %d %s", status, body)
	}
	if got := <-cancelled; got != "trn_1" {
		t.Fatalf("cancelled turn = %q", got)
	}
	if status, body = mobileDo(http.MethodPost, base+"/read", nil); status != http.StatusOK || !strings.Contains(string(body), "cleared") {
		t.Fatalf("read = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, base+"/acknowledge", nil); status != http.StatusOK || !strings.Contains(string(body), "ses_1") {
		t.Fatalf("acknowledge = %d %s", status, body)
	}

	uploadReq, _ := http.NewRequest(http.MethodPost, mobileBase+base+"/attachments?name=shot.png", strings.NewReader("png"))
	uploadReq.Header.Set("Authorization", "Bearer "+claimResult.DeviceToken)
	uploadReq.Header.Set("Content-Type", "image/png")
	uploadResp, err := mobileClient.Do(uploadReq)
	if err != nil {
		t.Fatal(err)
	}
	uploadBody, _ := io.ReadAll(uploadResp.Body)
	uploadResp.Body.Close()
	if uploadResp.StatusCode != http.StatusOK {
		t.Fatalf("upload = %d %s", uploadResp.StatusCode, uploadBody)
	}
	select {
	case request := <-uploaded:
		if request.Name != "shot.png" || request.Mime != "image/png" || request.Data != protocol.EncodeBase64([]byte("png")) {
			t.Fatalf("upload params = %+v", request)
		}
	case <-time.After(time.Second):
		t.Fatal("upload was not forwarded")
	}

	status, body = mobileDo(http.MethodGet, base+"/attachments/att_1/preview", nil)
	if status != http.StatusOK || string(body) != "png" {
		t.Fatalf("preview = %d %q", status, body)
	}

	// Host-delivered shell bundle and read-only workbench routes.
	status, body = mobileDo(http.MethodGet, "/m/v1/shell", nil)
	if status != http.StatusOK {
		t.Fatalf("shell = %d %s", status, body)
	}
	var shellResponse struct {
		Version int    `json:"version"`
		Hash    string `json:"hash"`
		HTML    string `json:"html"`
	}
	if err := json.Unmarshal(body, &shellResponse); err != nil {
		t.Fatalf("shell decode: %v", err)
	}
	if shellResponse.Version == 0 || len(shellResponse.Hash) != 32 || !strings.Contains(shellResponse.HTML, "<div id=\"root\">") {
		t.Fatalf("shell response = version %d hash %q html %.80q", shellResponse.Version, shellResponse.Hash, shellResponse.HTML)
	}
	worktreeBase := "/m/v1/hosts/" + hostID + "/worktrees/wt_1"
	if status, body = mobileDo(http.MethodGet, worktreeBase+"/files?path=src", nil); status != http.StatusOK || !strings.Contains(string(body), "src/a.ts") {
		t.Fatalf("files = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodGet, worktreeBase+"/file-index?q=a", nil); status != http.StatusOK || !strings.Contains(string(body), "src/a.ts") {
		t.Fatalf("file-index = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodGet, worktreeBase+"/file?path=src/a.ts", nil); status != http.StatusOK || !strings.Contains(string(body), "hello") {
		t.Fatalf("file = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, worktreeBase+"/git/status", map[string]any{"includeStats": true}); status != http.StatusOK || !strings.Contains(string(body), "src/a.ts") {
		t.Fatalf("git status = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, worktreeBase+"/git/diff", map[string]any{"path": "src/a.ts", "scope": "unstaged"}); status != http.StatusOK || !strings.Contains(string(body), "patch") {
		t.Fatalf("git diff = %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, worktreeBase+"/files/write", map[string]any{"path": "src/a.ts", "data": "x"}); status == http.StatusOK {
		t.Fatalf("write route must not be mounted on the mobile listener: %d %s", status, body)
	}
	if status, body = mobileDo(http.MethodPost, worktreeBase+"/git/commit", map[string]any{"message": "x"}); status == http.StatusOK {
		t.Fatalf("git commit must not be mounted on the mobile listener: %d %s", status, body)
	}
	shellReq, _ := http.NewRequest(http.MethodGet, mobileBase+"/m/v1/shell", nil)
	shellResp, err := mobileClient.Do(shellReq)
	if err != nil {
		t.Fatal(err)
	}
	shellResp.Body.Close()
	if shellResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated shell = %d", shellResp.StatusCode)
	}

	unauthReq, _ := http.NewRequest(http.MethodPost, mobileBase+base+"/prompt", strings.NewReader(`{"text":"x"}`))
	unauthReq.Header.Set("Content-Type", "application/json")
	unauthResp, err := mobileClient.Do(unauthReq)
	if err != nil {
		t.Fatal(err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated prompt = %d", unauthResp.StatusCode)
	}
}
