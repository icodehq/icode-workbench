package bot

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/icodehq/icode-workbench/server/internal/botavatar"
	"github.com/icodehq/icode-workbench/server/internal/hostdata"
)

func TestCreateAssignsDeterministicDefaultAvatar(t *testing.T) {
	service, _, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{Name: "Relay", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	want := botavatar.Default("Relay", "", bot.ID)
	if bot.AvatarSprite != want.Sprite || bot.AvatarAccent != want.Accent {
		t.Fatalf("avatar = %s/%s, want %s/%s", bot.AvatarSprite, bot.AvatarAccent, want.Sprite, want.Accent)
	}
	if !botavatar.IsSprite(bot.AvatarSprite) || !botavatar.IsAccent(bot.AvatarAccent) {
		t.Fatalf("default avatar is invalid: %+v", bot)
	}
	// Known crew names map to their sprite even when created without fields.
	yancy, err := service.Create(ctx, CreateInput{Name: "Yancy", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	if yancy.AvatarSprite != "chevron" || yancy.AvatarAccent != "cobalt" {
		t.Fatalf("Yancy avatar = %s/%s", yancy.AvatarSprite, yancy.AvatarAccent)
	}
	// Old clients still get a coherent legacy pair.
	wantShape, wantColor := botavatar.LegacyFor(bot.AvatarSprite, bot.AvatarAccent)
	if bot.AvatarShape != wantShape || bot.AvatarColor != wantColor {
		t.Fatalf("legacy mirror = %s/%s, want %s/%s", bot.AvatarShape, bot.AvatarColor, wantShape, wantColor)
	}
}

func TestCreateAcceptsExplicitAvatarAndValidates(t *testing.T) {
	service, _, _, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Atlas", Harness: "claude", PermissionMode: "ask",
		AvatarSprite: "percent", AvatarAccent: "plum",
	})
	if err != nil {
		t.Fatal(err)
	}
	if bot.AvatarSprite != "percent" || bot.AvatarAccent != "plum" {
		t.Fatalf("explicit avatar = %+v", bot)
	}
	shape, color := botavatar.LegacyFor("percent", "plum")
	if bot.AvatarShape != shape || bot.AvatarColor != color {
		t.Fatalf("legacy mirror = %s/%s", bot.AvatarShape, bot.AvatarColor)
	}
	// Sprite without accent gets that sprite's default accent.
	half, err := service.Create(ctx, CreateInput{Name: "Half", Harness: "claude", PermissionMode: "ask", AvatarSprite: "tilde"})
	if err != nil {
		t.Fatal(err)
	}
	if half.AvatarAccent != "plum" {
		t.Fatalf("sprite default accent = %q, want plum", half.AvatarAccent)
	}
	if _, err := service.Create(ctx, CreateInput{Name: "Bogus", Harness: "claude", AvatarSprite: "not-a-sprite"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid sprite error = %v", err)
	}
	if _, err := service.Create(ctx, CreateInput{Name: "Bogus2", Harness: "claude", AvatarAccent: "neon"}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid accent error = %v", err)
	}
}

func TestCreateKeepsLegacyFieldsForOldClients(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Patch", Harness: "claude", PermissionMode: "ask",
		AvatarShape: "cloud", AvatarColor: "teal",
	})
	if err != nil {
		t.Fatal(err)
	}
	if bot.AvatarShape != "cloud" || bot.AvatarColor != "teal" {
		t.Fatalf("legacy fields rewritten: %s/%s", bot.AvatarShape, bot.AvatarColor)
	}
	if bot.AvatarSprite == "" || bot.AvatarAccent != "teal" {
		t.Fatalf("derived avatar = %s/%s", bot.AvatarSprite, bot.AvatarAccent)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.AvatarSprite != bot.AvatarSprite || stored.AvatarAccent != bot.AvatarAccent {
		t.Fatalf("stored avatar = %s/%s", stored.AvatarSprite, stored.AvatarAccent)
	}
}

func TestCreateInjectedAvatarHook(t *testing.T) {
	dataDir := t.TempDir()
	store, err := hostdata.Open(dataDir + "/host.db")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	service, err := New(Options{
		Store: store, DataDir: dataDir, Now: func() time.Time { return botTestNow },
		AssignAvatar: func(name, role, id string) (string, string) { return "slash", "rosewood" },
	})
	if err != nil {
		t.Fatal(err)
	}
	bot, err := service.Create(context.Background(), CreateInput{Name: "Hooked", Harness: "claude", PermissionMode: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	if bot.AvatarSprite != "slash" || bot.AvatarAccent != "rosewood" {
		t.Fatalf("injected avatar = %s/%s", bot.AvatarSprite, bot.AvatarAccent)
	}
}

func TestUpdateAvatarAndLegacyCompatibility(t *testing.T) {
	service, _, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Atlas", Harness: "claude", PermissionMode: "ask",
		AvatarSprite: "chevron", AvatarAccent: "cobalt",
	})
	if err != nil {
		t.Fatal(err)
	}
	sprite := "brace"
	accent := "terracotta"
	updated, err := service.Update(ctx, bot.ID, UpdateInput{AvatarSprite: &sprite, AvatarAccent: &accent})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Bot.AvatarSprite != "brace" || updated.Bot.AvatarAccent != "terracotta" {
		t.Fatalf("updated avatar = %+v", updated.Bot)
	}
	shape, color := botavatar.LegacyFor("brace", "terracotta")
	if updated.Bot.AvatarShape != shape || updated.Bot.AvatarColor != color {
		t.Fatalf("updated legacy mirror = %s/%s", updated.Bot.AvatarShape, updated.Bot.AvatarColor)
	}
	bad := "nope"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{AvatarSprite: &bad}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid sprite update = %v", err)
	}
	badAccent := "neon"
	if _, err := service.Update(ctx, bot.ID, UpdateInput{AvatarAccent: &badAccent}); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("invalid accent update = %v", err)
	}
	// An old client updates legacy shape/color only: legacy fields are kept
	// and a new stable sprite identity is derived from them.
	legacyShape := "bloom"
	legacyColor := "rose"
	legacyUpdate, err := service.Update(ctx, bot.ID, UpdateInput{AvatarShape: &legacyShape, AvatarColor: &legacyColor})
	if err != nil {
		t.Fatal(err)
	}
	if legacyUpdate.Bot.AvatarShape != "bloom" || legacyUpdate.Bot.AvatarColor != "rose" {
		t.Fatalf("legacy update lost fields: %s/%s", legacyUpdate.Bot.AvatarShape, legacyUpdate.Bot.AvatarColor)
	}
	want := botavatar.Resolve("", "", "bloom", "rose", "Atlas", "", bot.ID)
	if legacyUpdate.Bot.AvatarSprite != want.Sprite || legacyUpdate.Bot.AvatarAccent != want.Accent {
		t.Fatalf("legacy update avatar = %s/%s, want %s/%s", legacyUpdate.Bot.AvatarSprite, legacyUpdate.Bot.AvatarAccent, want.Sprite, want.Accent)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.AvatarSprite != want.Sprite || stored.AvatarAccent != want.Accent {
		t.Fatalf("legacy update not persisted: %+v", stored)
	}
}

func TestLegacyBotsResolveDeterministicallyAcrossRestart(t *testing.T) {
	dataDir := t.TempDir()
	store, err := hostdata.Open(dataDir + "/host.db")
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	ctx := context.Background()
	// Simulate rows created before schema v16: empty sprite/accent columns.
	sprites := map[string]bool{}
	for index := 0; index < 20; index++ {
		rec := hostdata.Bot{
			ID: fmt.Sprintf("bot_legacy_%02d", index), Name: "Operator", Role: "Generalist",
			AvatarShape: "orb", AvatarColor: "ink", Harness: "claude", PermissionMode: "ask",
			WorkspacePath: fmt.Sprintf("/bots/legacy_%02d", index), WorkspacePathKey: fmt.Sprintf("/bots/legacy_%02d", index),
			WorkspaceManaged: true, CreatedAt: botTestNow, UpdatedAt: botTestNow,
		}
		if err := store.Bots().Insert(ctx, rec); err != nil {
			t.Fatal(err)
		}
	}
	service, err := New(Options{Store: store, DataDir: dataDir, Now: func() time.Time { return botTestNow }})
	if err != nil {
		t.Fatal(err)
	}
	first, err := service.List(ctx)
	if err != nil || len(first) != 20 {
		t.Fatalf("list = %d, %v", len(first), err)
	}
	for _, rec := range first {
		if !botavatar.IsSprite(rec.AvatarSprite) || !botavatar.IsAccent(rec.AvatarAccent) {
			t.Fatalf("legacy bot resolved invalid avatar: %+v", rec)
		}
		sprites[rec.AvatarSprite] = true
	}
	if len(sprites) < 4 {
		t.Fatalf("20 identical legacy bots resolved to only %d sprites", len(sprites))
	}
	// A fresh Service instance (host restart) resolves to the same identities.
	restarted, err := New(Options{Store: store, DataDir: dataDir, Now: func() time.Time { return botTestNow }})
	if err != nil {
		t.Fatal(err)
	}
	second, err := restarted.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for index := range first {
		if first[index].AvatarSprite != second[index].AvatarSprite || first[index].AvatarAccent != second[index].AvatarAccent {
			t.Fatalf("restart changed avatar: %+v vs %+v", first[index], second[index])
		}
	}
	// Legacy rows were not rewritten by reads.
	stored, err := store.Bots().Get(ctx, "bot_legacy_00")
	if err != nil {
		t.Fatal(err)
	}
	if stored.AvatarSprite != "" || stored.AvatarAccent != "" {
		t.Fatalf("read rewrote legacy row: %+v", stored)
	}
	if stored.AvatarShape != "orb" || stored.AvatarColor != "ink" {
		t.Fatalf("legacy fields changed: %+v", stored)
	}
}

func TestHarnessSwitchPreservesAndUpdatesAvatar(t *testing.T) {
	service, sessions, store, _ := newBotTestService(t)
	ctx := context.Background()
	bot, err := service.Create(ctx, CreateInput{
		Name: "Nova", Harness: "claude", PermissionMode: "ask",
		AvatarSprite: "chevron", AvatarAccent: "cobalt",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.EnsureHomeChat(ctx, bot.ID); err != nil {
		t.Fatal(err)
	}
	// Switching the harness together with an identity edit keeps both: the new
	// Home chat is created and the updated sprite/accent are returned/stored.
	harness := "antigravity"
	sprite := "at"
	accent := "teal"
	switched, err := service.Update(ctx, bot.ID, UpdateInput{
		Harness: &harness, AvatarSprite: &sprite, AvatarAccent: &accent,
		ConfirmHarnessSwitch: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if switched.Session == nil || switched.Session.Harness != "antigravity" || !switched.Session.BotHome {
		t.Fatalf("switch session = %+v", switched.Session)
	}
	if switched.Bot.AvatarSprite != "at" || switched.Bot.AvatarAccent != "teal" {
		t.Fatalf("switch avatar = %s/%s", switched.Bot.AvatarSprite, switched.Bot.AvatarAccent)
	}
	shape, color := botavatar.LegacyFor("at", "teal")
	if switched.Bot.AvatarShape != shape || switched.Bot.AvatarColor != color {
		t.Fatalf("switch legacy mirror = %s/%s", switched.Bot.AvatarShape, switched.Bot.AvatarColor)
	}
	stored, err := store.Bots().Get(ctx, bot.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.AvatarSprite != "at" || stored.AvatarAccent != "teal" || stored.Harness != "antigravity" {
		t.Fatalf("stored after switch = %+v", stored)
	}
	// A harness-only switch preserves the existing identity on the result.
	second, err := service.Create(ctx, CreateInput{
		Name: "Relay", Harness: "claude", PermissionMode: "ask",
		AvatarSprite: "slash", AvatarAccent: "rosewood",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.EnsureHomeChat(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	antigravity := "antigravity"
	preserved, err := service.Update(ctx, second.ID, UpdateInput{
		Harness: &antigravity, ConfirmHarnessSwitch: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if preserved.Bot.AvatarSprite != "slash" || preserved.Bot.AvatarAccent != "rosewood" {
		t.Fatalf("preserved avatar = %s/%s", preserved.Bot.AvatarSprite, preserved.Bot.AvatarAccent)
	}
	if len(sessions.created) < 4 {
		t.Fatalf("expected new home chats on switch, created = %d", len(sessions.created))
	}
}
