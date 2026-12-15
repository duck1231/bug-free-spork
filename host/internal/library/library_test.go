package library

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/duck1231/bug-free-spork/host/internal/config"
)

func write(t *testing.T, p, s string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseVDF(t *testing.T) {
	doc, err := ParseVDF(`// comment
"AppState"
{
	"appid"		"570"
	"Name"		"Dota \"2\""
	"UserConfig" { "language" "english" }
	unquoted value
}`)
	if err != nil {
		t.Fatal(err)
	}
	st := doc.Sub("appstate")
	if st.Str("APPID") != "570" || st.Str("name") != `Dota "2"` {
		t.Fatalf("bad parse: %+v", st)
	}
	if st.Path("userconfig").Str("language") != "english" || st.Str("unquoted") != "value" {
		t.Fatal("nested/unquoted parse failed")
	}
	if _, err := ParseVDF(`"a" { "b" "c"`); err == nil {
		t.Fatal("expected error for unterminated object")
	}
}

func TestSteamScan(t *testing.T) {
	root := t.TempDir()
	lib2 := t.TempDir()
	write(t, filepath.Join(root, "steamapps", "libraryfolders.vdf"), `"libraryfolders"
{
	"0" { "path" "`+filepath.ToSlash(root)+`" "apps" { "570" "1" } }
	"1" { "path" "`+filepath.ToSlash(lib2)+`" }
}`)
	write(t, filepath.Join(root, "steamapps", "appmanifest_570.acf"), `"AppState" { "appid" "570" "name" "Dota 2" "StateFlags" "4" "installdir" "dota 2 beta" }`)
	write(t, filepath.Join(root, "steamapps", "appmanifest_228980.acf"), `"AppState" { "appid" "228980" "name" "Steamworks Common Redistributables" "StateFlags" "4" }`)
	write(t, filepath.Join(lib2, "steamapps", "appmanifest_1091500.acf"), `"AppState" { "appid" "1091500" "name" "Cyberpunk 2077" "StateFlags" "1026" "installdir" "Cyberpunk 2077" }`)
	write(t, filepath.Join(root, "userdata", "123", "config", "localconfig.vdf"), `"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" {
		"570" { "LastPlayed" "1700000000" "Playtime" "4321" }
	} } } } }`)

	games, err := ScanSteamRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(games) != 2 {
		t.Fatalf("want 2 games (redistributables filtered), got %d: %+v", len(games), games)
	}
	byID := map[string]Game{}
	for _, g := range games {
		byID[g.ID] = g
	}
	dota := byID["steam:570"]
	if !dota.Installed || dota.PlaytimeMinutes != 4321 || dota.LastPlayed == nil || dota.LastPlayed.Unix() != 1700000000 {
		t.Fatalf("dota stats wrong: %+v", dota)
	}
	if dota.Launch.URI != "steam://rungameid/570" || filepath.Base(dota.Launch.ProcessDir) != "dota 2 beta" {
		t.Fatalf("dota launch wrong: %+v", dota.Launch)
	}
	if cp := byID["steam:1091500"]; cp.Installed {
		t.Fatal("StateFlags 1026 (update required, not fully installed bit) should not be installed")
	}
}

func TestEpicScan(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "a.item"), `{"DisplayName":"Fortnite","AppName":"Fortnite","InstallLocation":"C:\\Games\\Fortnite","CatalogNamespace":"fn","CatalogItemId":"4fe7","AppCategories":["public","games","applications"],"MainGameAppName":"Fortnite"}`)
	write(t, filepath.Join(dir, "b.item"), `{"DisplayName":"Some DLC","AppName":"dlc1","MainGameAppName":"Fortnite","AppCategories":["addons"]}`)
	write(t, filepath.Join(dir, "c.item"), `not json`)
	games, err := ScanEpicManifests(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(games) != 1 || games[0].ID != "epic:Fortnite" || !games[0].Installed {
		t.Fatalf("unexpected: %+v", games)
	}
	if want := "com.epicgames.launcher://apps/fn:4fe7:Fortnite?action=launch&silent=true"; games[0].Launch.URI != want {
		t.Fatalf("uri %q", games[0].Launch.URI)
	}
}

func TestEmulatorAndManualScan(t *testing.T) {
	roms := t.TempDir()
	write(t, filepath.Join(roms, "Metroid Fusion (USA) [!].gba"), "x")
	write(t, filepath.Join(roms, "sub", "Pokemon_Emerald.gb"), "x")
	write(t, filepath.Join(roms, "readme.txt"), "x")
	exe := filepath.Join(t.TempDir(), "game.exe")
	write(t, exe, "x")
	cfg := &config.Config{
		Emulators: []config.Emulator{{ID: "mgba", Exe: "/opt/mgba", RomDirs: []string{roms}}},
		Manual:    []config.ManualGame{{Title: "Overwatch 2", Exe: exe, Platform: "battlenet"}},
		SteamPath: t.TempDir(), EpicManifestDir: t.TempDir(),
	}
	games := Scan(cfg)
	titles := map[string]Game{}
	for _, g := range games {
		titles[g.Title] = g
	}
	mf, ok := titles["Metroid Fusion"]
	if !ok || mf.Kind != "retro" || mf.System != "Game Boy / GBA" {
		t.Fatalf("rom not found/cleaned: %+v", games)
	}
	if mf.Launch.Args[0] != "-f" || filepath.Base(mf.Launch.Args[1]) != "Metroid Fusion (USA) [!].gba" {
		t.Fatalf("args: %v", mf.Launch.Args)
	}
	if _, ok := titles["Pokemon Emerald"]; !ok {
		t.Fatal("nested rom missing")
	}
	ow := titles["Overwatch 2"]
	if ow.ID != "manual:overwatch-2" || !ow.Installed || ow.Platform != "battlenet" {
		t.Fatalf("manual: %+v", ow)
	}
	if len(games) != 3 {
		t.Fatalf("want 3 got %d", len(games))
	}
}
