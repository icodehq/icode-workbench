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

<h2 align="center">Bots in deiner Agent-Workbench.</h2>

<p align="center">
  Open Source. Bring dein eigenes Claude Code, Codex, OpenCode, Pi oder Antigravity
  mit — auf diesem Rechner, in WSL oder auf jedem registrierten Host. Füge Bots mit
  Rolle, Anweisungen und eigenem Arbeitsbereich hinzu; setze mehrere in einen
  Gruppenraum mit gemeinsamer Timeline und gemeinsamem Arbeitsbereich, in dem sie
  sich Arbeit übergeben und Repository-Worker losschicken, die Ergebnisse
  zurückmelden. Danach prüfst du jeden Diff und behältst die letzte Entscheidung.
</p>

> Dies ist eine KI-unterstützte Übersicht. Der vollständige Inhalt und die
> maßgebliche Fassung stehen im [English README](README.md).

## Bots und Gruppenräume

- **Bots** — dauerhafte Teamkollegen mit Rolle, Anweisungen, eigenem Arbeitsbereich
  und eigenem Chat. Lege einen mit **New bot** (die **+**-Schaltfläche in der
  **Bots**-Seitenleiste) an und wähle Harness, Provider, Modell, Berechtigungsmodus
  und Anweisungen in **Bot settings**.
- **Bot Chat** — teilt Transkript, Composer, Anhänge, `@`-Erwähnungen und
  Warteschlangen-Steuerung mit dem Worktree-Chat und ergänzt den Bot-Kopf, die
  **Activity**- und **Files**-Panels sowie Worker-Karten.
- **Gruppenräume** — eine gemeinsame Unterhaltung mehrerer Bots mit einer Timeline
  und einem Arbeitsbereich. Wer antwortet, wählst du über **Coordinator** (der
  Standard-Antworter, wenn ein Beitrag niemanden erwähnt), **All bots** oder **Only
  when mentioned**. `@`-Erwähnungen übergeben Arbeit ohne Limit für Antworten
  oder Übergabetiefe; Berechtigungs- und Fragenanfragen sammeln sich in einem
  Genehmigungs-Panel mit Mitglieder-Umschalter.
- **Gemeinsamer Arbeitsbereich und Dateien** — jeder Raum hat einen gemeinsamen
  Arbeitsbereichsordner auf dem Host des Raums. Die rechte Seitenleiste hat drei
  Tabs: **Items**, **Members** und **Files**. Files zeigt den gemeinsamen
  Arbeitsbereich neben dem jedes Mitglieds, mit Autoren-bewussten Links und
  Inline-Vorschauen für Bilder, Audio und Video.
- **Repository-Worker** — ein Bot kann Programmierarbeit an einen Worker übergeben,
  statt selbst Dateien zu bearbeiten. Jeder Worker ist eine normale Chat-Sitzung im
  eigenen verwalteten Git-Worktree; ein Bot kann bis zu vier aktive Worker
  gleichzeitig haben. Ein Worker, der in einem neuen Worktree gestartet wurde,
  bekommt diesen Worktree automatisch bereinigt, sobald er 24 Stunden im Endzustand
  (abgeschlossen, fehlgeschlagen oder gestoppt) ist und der Host bestätigt, dass der
  Branch gemergt, der Checkout sauber und keine aktive Sitzung vorhanden ist.
  Worker in einem bestehenden Worktree werden nie automatisch bereinigt. Fragen
  und Berechtigungsanfragen eines Workers werden für dich angeheftet und wecken
  den entsendenden Bot: Er kann Fragen beantworten (außer als „nur für Personen“
  markierte) und Berechtigungen ablehnen; einmal erlauben kann er nur, wenn du
  **Coordinator approvals** für diesen Bot aktivierst. Die Freigabe für die ganze
  Sitzung bleibt immer eine Entscheidung eines Menschen.
- **Bot-Verwaltung über die CLI (`icodectl`)** — jeder Bot-Chat hat `icodectl`
  über die Umgebungsvariable `ICODE_CLI_COMMAND` verfügbar. Nur ein Bot, dem du
  ausdrücklich **Can manage bots** gibst, darf andere Bots und Räume verwalten,
  und nur auf seinem eigenen Host und innerhalb seiner eigenen Rechte (standardmäßig
  aus, mit Limits für Sub-Bots und Tiefe, nicht vererbt, jede Verwaltungsänderung
  landet in einem Audit-Log). Einbahnstraßen-Aktionen — einen Bot löschen, einen
  Raum stoppen oder löschen, Berechtigungsanfragen von Raummitgliedern erlauben
  oder ablehnen — bleiben in der Desktop-Oberfläche des Besitzers.

## Funktionen

- **Worktrees und Sitzungen.** Öffne ein Repository, lege einen Worktree auf
  eigenem Branch an und starte echte Harness-Sitzungen darin — so viele parallel
  wie nötig. Sitzungen laufen in echten PTYs (oder strukturiertem Chat), wo der
  Code liegt: auf lokalen, WSL- oder Remote-Hosts.
- **Review direkt vor Ort.** Prüfe den Diff neben dem Terminal, verankere Notizen
  an exakten Zeilen und schicke einen Request-changes-Prompt an eine laufende
  Sitzung im selben Worktree. Stage, Commit, Amend, Pull, Push und
  Konfliktlösung ohne die Workbench zu verlassen.
- **Echter Editor und Vorschauen.** Monaco bearbeitet Dateien direkt. Markdown,
  HTML Design Mode, CSV, Office, PDF, Bilder, Audio und Video lassen sich ohne
  andere App als Vorschau öffnen.
- **Alle Hosts in einem Baum.** Dieser Rechner, ein verwalteter WSL-Gast und
  weitere mit `icodelet` registrierte Maschinen teilen sich eine Seitenleiste.
- **Mobile Companion (Vorschau).** Koppele ein Smartphone, um Aufmerksamkeit über
  Hosts hinweg zu verfolgen, Berechtigungen und Fragen inline zu beantworten,
  nativ zu chatten und die hostgelieferte Terminal-, Changes- und Files-Ansicht zu
  öffnen (Changes und Files sind schreibgeschützt; Terminal hängt an der aktiven
  Sitzung).
- **Handlungsfähige Aufmerksamkeit.** Sitzungszeilen zeigen Working, Needs you,
  Needs permission, Finished, Stopped oder Failed aus Harness-Hooks, OSC 7501 und
  verwalteten Plugins — nie durch Screen-Scraping. Eine Attention-Liste sammelt
  projektübergreifend, was dich braucht.
- **Updates, die keine Sitzungen abbrechen.** Ein eigenständiger Runtime-Manager
  und versionierte Sitzungs-Daemons halten Terminals, Chat-Bridges und
  Harness-Prozesse über routinemäßige Updates und Host-Neustarts hinweg am Leben.
  Nur ein ausdrückliches **Stop & Quit** beendet Sitzungen.
- **Local-first, selbst gehostet.** Der Zustand liegt lokal auf jedem Host. Es gibt
  keinen gehosteten Dienst, keine Telemetrie und keinen Modell-API-Aufruf durch
  iCode.

## Unterstützte Harnesses

| Harness | Start | Aktivität | Fortsetzen |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, Titel | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, Titel | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Verwaltetes TUI-Plugin | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, Titel | `--session` |
| **Antigravity** | `agy` | Strukturierter Chat über `agy acp`; Lebenszyklus-Status in Terminal-Sitzungen | `--conversation` / `--continue` |

## Installation

Lade den neuesten Desktop-Installer von der
[Releases-Seite](https://github.com/icodehq/icode-workbench/releases/latest) herunter.

| Plattform | Installer |
|---|---|
| **Windows x64** | NSIS-Installer (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg oder zip |

Release-Builds sind derzeit auf allen Plattformen unsigniert. Android- und
iOS-Vorschau-Builds sind im [English README](README.md) unter
[Mobile companion install (preview)](README.md#mobile-companion-install-preview)
beschrieben. iCode ist pre-1.0; Funktionen und Speicherschemata können sich
zwischen Releases ändern.

## Mehr erfahren

- [English README](README.md) (maßgebliche Fassung)
- [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Contributing](.github/CONTRIBUTING.md) · [Translations](TRANSLATIONS.md)

> Diese Übersetzung ist eine KI-unterstützte Übersicht; bei Abweichungen gilt das
> Englische.
