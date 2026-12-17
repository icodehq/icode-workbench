# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <strong>Français</strong>
</p>

<h3 align="center">Faites tourner une flotte d’agents. Gardez le jugement.</h3>

<p align="center">
  iCode Workbench est l’environnement de développement open source pour agents, dédié à
  Claude Code, Codex, OpenCode et Pi. Les hôtes locaux, WSL et distants partagent un même
  workbench, avec de vrais terminaux, des worktrees Git et la revue dans le checkout où
  l’agent a travaillé. Le terminal est détenu par un host détaché : fermer la fenêtre ou
  quitter l’application n’arrête pas les agents.
</p>

<p align="center">
  <strong>Pas de télémétrie. Pas de compte cloud. Pas d’analyse.</strong><br/>
  iCode n’a ni service hébergé, ni identifiant d’installation, ni point de terminaison
  d’analyse ; l’application n’appelle pas non plus d’API de modèle.
  <a href="PRIVACY.md">Voir tous les appels sortants →</a>
</p>

## Pourquoi iCode Workbench ?

- **Tous les hôtes, un seul workbench.** Un hôte local, une machine invitée WSL gérée et
  des machines distantes enregistrées avec `icodelet` partagent la même barre latérale.
  Les agents s’exécutent là où se trouve le code.
- **Le worktree est l’unité de travail.** Chaque dépôt possède un checkout principal et
  autant de worktrees Git gérés que nécessaire ; sessions, fichiers, diffs et historique
  sont rattachés au worktree ouvert, donc le travail parallèle ne modifie jamais le même
  checkout.
- **De vrais terminaux, pas une réécriture en chat.** Chaque session est le TUI propre au
  harness, exécuté dans un vrai PTY, avec le défilement, les couleurs, les liens et les
  invites de permission préservés. Le host détaché possède le processus ; fermer la
  fenêtre ne l’arrête pas.
- **Relire là où l’agent a travaillé.** L’inspecteur permanent affiche Changes, Files et
  History ; les diffs s’ouvrent dans des onglets centraux à côté du terminal, et vous
  pouvez indexer, désindexer, abandonner, committer, amender, tirer, pousser, publier et
  résoudre les conflits sans quitter le workbench.
- **Fichiers et aperçus.** Le panneau Files filtre pendant la saisie, trie par nom,
  type ou date de modification, limite la vue à un dossier, masque les fichiers
  ignorés ou cachés, suit les changements en direct et accepte le glisser-déposer
  de fichiers ou dossiers depuis le système pour des envois par morceaux (annuler,
  réessayer, annuler l’opération) ; le menu d’un dossier ouvre un onglet de
  terminal classique. HTML, Markdown, CSV/TSV, Office, PDF, images, audio et vidéo
  s’affichent dans le workbench, et HTML propose Design Mode pour annoter les
  éléments.

- **Un état sans scraping d’écran.** Les hooks Claude Code, le plugin TUI géré
  d’OpenCode et l’OSC 7501 natif de Codex/Pi fournissent l’activité : en cours, besoin de
  vous, besoin de permission, terminé, arrêté ou échoué. Les lignes de session affichent
  un point d’état et une ligne de statut ; la liste Attention regroupe les sessions à
  traiter.
- **Local-first, auto-hébergé.** L’état vit dans SQLite sur chaque hôte ; pas de service
  hébergé, pas de télémétrie, et iCode n’appelle jamais d’API de modèle. Votre harness
  conserve ses identifiants et parle à l’endpoint que vous avez configuré.
- **Bureau et navigateur, mêmes données.** L’application de bureau intègre le host et
  l’API ; le même client web peut être servi par `icode-api`, avec connexion dans le
  navigateur, mise en page mobile et rôles administrateur/membre.

## Harness pris en charge

| Harness | Source d’activité | Reprise |
|---|---|---|
| **Claude Code** | Hooks gérés, OSC 7501, titre du terminal | `--resume` / `--continue` |
| **Codex** | OSC 7501, titre du terminal | `resume` / `resume --last` |
| **OpenCode** | Plugin TUI géré | `--session` / `--continue` |
| **Pi** | OSC 7501, titre du terminal | `--session` |

La détection est tri-état et consciente de la cible : disponible, indisponible après une
vraie sonde, ou échec de détection réessayable. Un CLI installé sous Windows mais absent
dans une distribution WSL est correctement signalé. Une session démarrée explicitement
avec **Start without prompts** utilise le mode non interactif propre à ce harness ; iCode
ne répond jamais à une invite de permission.

## Installation

Téléchargez le dernier installateur depuis la
[page Releases](https://github.com/icodehq/icode-workbench/releases/latest) :

| Plateforme | Artefacts |
|---|---|
| **Windows x64** | Installateur NSIS (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg ou zip |

Paramètres → Mises à jour permet de vérifier, télécharger et installer une nouvelle
version ; sous Windows, la mise à jour s’installe silencieusement et relance iCode. iCode
est encore en pre-1.0 : fonctionnalités et schémas de stockage peuvent changer d’une
version à l’autre.

## Compiler depuis les sources

**Prérequis :** Node 24.x (`.nvmrc` épingle 24.15.0), Corepack avec pnpm 11.16.0, Go 1.26,
Git, et au moins un harness dans le `PATH`. Linux a aussi besoin de `build-essential` et
`python3` ; macOS a besoin des Xcode Command Line Tools.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # ou win / mac
```

## Statut

iCode Workbench est en développement actif et évolue rapidement. Les fonctionnalités, les
schémas de stockage et le packaging peuvent changer d’une version à l’autre. Appliquez les
bonnes pratiques Git sur du vrai travail et consultez le
[journal des modifications](CHANGELOG.md) avant de mettre à jour.

> Ceci est une présentation traduite. Le [README anglais](README.md) fait foi ; la version
> anglaise contient tous les détails.

[README anglais](README.md) · [Contribuer](.github/CONTRIBUTING.md) ·
[Sécurité](SECURITY.md) · [Traductions](TRANSLATIONS.md) · [Journal des modifications](CHANGELOG.md)
