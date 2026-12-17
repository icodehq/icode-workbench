# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <strong>Deutsch</strong> ·
  <a href="README.fr.md">Français</a>
</p>

<h3 align="center">Betreibe eine Agentenflotte. Behalte das Urteil.</h3>

<p align="center">
  iCode Workbench ist die Open-Source-Agent-Entwicklungsumgebung für Claude Code, Codex,
  OpenCode und Pi. Lokale, WSL- und Remote-Hosts in einem einzigen Workbench, mit echten
  Terminals und Git-Worktrees sowie Review in dem Checkout, in dem der Agent gearbeitet
  hat. Das Terminal gehört einem eigenständigen Host: Das Schließen des Fensters oder
  Beenden der App stoppt den Agenten nicht.
</p>

<p align="center">
  <strong>Keine Telemetrie. Kein Cloud-Konto. Keine Analyse.</strong><br/>
  iCode hat keinen gehosteten Dienst, keine Installations-ID und keinen Analyse-Endpunkt;
  auch aus der App werden keine Modell-APIs aufgerufen.
  <a href="PRIVACY.md">Alle ausgehenden Aufrufe ansehen →</a>
</p>

## Warum iCode Workbench?

- **Jeder Host in einer Workbench.** Ein lokaler Host, ein verwalteter WSL-Gast und über
  `icodelet` registrierte Remote-Rechner teilen sich eine Seitenleiste. Agenten laufen
  dort, wo der Code liegt.
- **Worktrees sind die Arbeitseinheit.** Jedes Repository hat einen primären Checkout
  und beliebig viele verwaltete Git-Worktrees auf eigenen Branches; Sitzungen, Dateien,
  Diffs und Historie sind an den geöffneten Worktree gebunden, sodass parallele Arbeit
  nie denselben Checkout ändert.
- **Echte Terminals, keine Chat-Neuimplementierung.** Jede Sitzung ist die eigene TUI
  des Harness in einem echten PTY, mit Scrollback, Farben, Links und
  Berechtigungsabfragen. Ein eigenständiger Host besitzt den Prozess; das Schließen des
  Fensters oder Beenden der App stoppt eine Sitzung nicht.
- **Review dort, wo der Agent gearbeitet hat.** Der Inspektor hält Changes, Files und
  History für den aktiven Worktree. Diffs öffnen sich als zentrale Tabs neben dem
  Terminal; Staging, Unstaging, Verwerfen, Committen, Amend, Pull, Push, Publish und
  Konfliktlösung ohne Verlassen der Workbench.
- **Dateien und Vorschauen.** Das Files-Panel filtert beim Tippen, sortiert nach
  Name, Typ oder Änderungszeit, grenzt auf Ordner ein, blendet ignorierte oder
  versteckte Dateien ein und aus, beobachtet Änderungen live und nimmt per
  Drag-and-drop Dateien oder Ordner vom System für gechunkte Uploads an (Abbrechen,
  Erneut versuchen, Rückgängig); das Ordner-Menü öffnet einen normalen Terminal-Tab.
  HTML, Markdown, CSV/TSV, Office, PDF, Bilder sowie Audio und Video werden in der
  Workbench angezeigt; HTML bietet Design Mode zum Kommentieren von Elementen.

- **Aufmerksamkeit ohne Screen-Scraping.** Claude-Code-Hooks, das verwaltete TUI-Plugin
  von OpenCode und der native OSC-7501-Status von Codex und Pi speisen die
  Sitzungszeile und die Attention-Liste: arbeitet, braucht dich, braucht Berechtigung,
  abgeschlossen, gestoppt oder fehlgeschlagen.
- **Local-first, selbst gehostet.** Der Zustand liegt in SQLite auf jedem Host; es gibt
  keinen gehosteten Dienst, keine Telemetrie und keine Modell-API-Aufrufe von iCode.
  Dein Harness behält seine Zugangsdaten und spricht mit dem von dir konfigurierten
  Endpunkt.
- **Desktop und Browser, dieselben Daten.** Die Desktop-App bettet Host und API ein;
  derselbe Web-Client kann von `icode-api` ausgeliefert werden, mit Browser-Anmeldung,
  mobilem Layout und Admin-/Mitgliederrollen.

## Unterstützte Harnesses

| Harness | Aktivitätsquelle | Fortsetzen |
|---|---|---|
| **Claude Code** | Verwaltete Hooks, OSC 7501, Terminaltitel | `--resume` / `--continue` |
| **Codex** | OSC 7501, Terminaltitel | `resume` / `resume --last` |
| **OpenCode** | Verwaltetes TUI-Plugin | `--session` / `--continue` |
| **Pi** | OSC 7501, Terminaltitel | `--session` |

Die Erkennung ist dreiwertig und kennt das Zielsystem: verfügbar, nach einer echten
Prüfung nicht verfügbar oder ein wiederholbarer Erkennungsfehler. Eine CLI, die unter
Windows installiert, in einer WSL-Distribution aber nicht vorhanden ist, wird korrekt
unterschieden. Eine Sitzung, die du ausdrücklich mit **Start without prompts** startest,
nutzt den nicht-interaktiven Modus des jeweiligen Harness; iCode selbst beantwortet nie
eine Berechtigungsabfrage.

## Installation

Lade den neuesten Installer von der
[Releases-Seite](https://github.com/icodehq/icode-workbench/releases/latest) herunter:

| Plattform | Artefakte |
|---|---|
| **Windows x64** | NSIS-Installer (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg oder zip |

Unter Einstellungen → Updates kannst du eine neue Version prüfen, herunterladen und
installieren; unter Windows läuft das Update still und startet iCode neu. iCode ist noch
pre-1.0; Funktionen und Speicherschemata können sich zwischen Versionen ändern.

## Aus dem Quellcode bauen

**Voraussetzungen:** Node 24.x (`.nvmrc` pinnt 24.15.0), Corepack mit pnpm 11.16.0,
Go 1.26, Git und mindestens ein Harness im `PATH`. Linux braucht zusätzlich
`build-essential` und `python3`; macOS braucht die Xcode Command Line Tools.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # oder win / mac
```

## Status

iCode Workbench befindet sich in aktiver Entwicklung und iteriert schnell. Funktionen,
Speicherschemata und Paketierung können sich zwischen Versionen ändern. Arbeite an
echten Projekten mit üblicher Git-Hygiene und lies vor einem Upgrade das
[Changelog](CHANGELOG.md).

> Dies ist eine übersetzte Übersicht. Das [englische README](README.md) ist die
> maßgebliche Quelle; alle Details stehen dort.

[English README](README.md) · [Mitwirken](.github/CONTRIBUTING.md) ·
[Sicherheit](SECURITY.md) · [Übersetzungen](TRANSLATIONS.md) · [Changelog](CHANGELOG.md)
