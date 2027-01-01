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

<h2 align="center">Des Bots dans votre workbench d’agents.</h2>

<p align="center">
  Open source. Amenez votre propre Claude Code, Codex, OpenCode, Pi ou Antigravity —
  sur cet ordinateur, dans WSL ou sur n’importe quel hôte enrôlé. Ajoutez des Bots
  avec rôle, instructions et espace de travail privé ; réunissez-en plusieurs dans
  un salon de groupe partageant une même chronologie et un même espace de travail,
  où ils se passent le travail et envoient des workers de dépôt qui rendent compte.
  Ensuite, relisez chaque diff et gardez la décision finale.
</p>

> Ceci est une vue d’ensemble traduite avec l’aide d’une IA. Le contenu complet et
> la version de référence se trouvent dans le [English README](README.md).

## Bots et salons de groupe

- **Bots** — des coéquipiers persistants avec rôle, instructions, espace de travail
  privé et chat dédié. Créez-en un avec **New bot** (le bouton **+** de la barre
  latérale **Bots**) et choisissez harness, fournisseur, modèle, mode de permission
  et instructions dans **Bot settings**.
- **Bot Chat** — partage transcription, composeur, pièces jointes, mentions `@` et
  contrôles de file avec le chat d’un worktree, et ajoute l’en-tête du Bot, les
  panneaux **Activity** et **Files**, ainsi que les cartes de worker.
- **Salons de groupe** — une conversation partagée entre plusieurs Bots, avec une
  seule chronologie et un seul espace de travail. Choisissez qui répond :
  **Coordinator** (le répondeur par défaut quand un message ne mentionne personne),
  **All bots** ou **Only when mentioned**. Les mentions `@` permettent de se passer
  le travail sans limite de réponses ni de profondeur de relais ; les demandes de
  permission et les questions se rassemblent dans un panneau d’approbation avec
  sélecteur de membre.
- **Espace de travail et fichiers partagés** — chaque salon possède un dossier
  d’espace de travail partagé sur son hôte. La barre latérale droite a trois
  onglets : **Items**, **Members** et **Files**. Files montre l’espace partagé à
  côté de celui de chaque membre, avec des liens tenant compte de l’auteur et des
  aperçus intégrés pour images, audio et vidéo.
- **Workers de dépôt** — un Bot peut confier du travail de code à un worker plutôt
  que de modifier les fichiers lui-même. Chaque worker est une session de chat
  normale dans son propre worktree Git géré ; un Bot peut avoir jusqu’à quatre
  workers actifs à la fois. Un worker lancé dans un nouveau worktree voit ce
  worktree nettoyé automatiquement une fois qu’il est resté 24 heures dans un état
  terminal (terminé, échoué ou arrêté) et que l’hôte confirme que la branche est
  fusionnée, le checkout propre et aucune session active ne l’utilise. Les workers
  lancés dans un worktree existant ne sont jamais nettoyés automatiquement. Les
  questions et demandes de permission d’un worker sont épinglées pour vous et
  réveillent le Bot qui l’a envoyé : il peut répondre aux questions (sauf celles
  marquées « personnes uniquement ») et refuser une permission ; il ne peut
  autoriser une fois que si vous activez **Coordinator approvals** pour ce Bot.
  Autoriser pour toute la session reste toujours la décision d’une personne.
- **Gestion des Bots en CLI (`icodectl`)** — chaque chat de Bot dispose d’`icodectl`
  via la variable d’environnement `ICODE_CLI_COMMAND`. Seul un Bot auquel vous
  accordez explicitement **Can manage bots** peut gérer d’autres Bots et salons, et
  uniquement sur son propre hôte et dans la limite de ses propres permissions
  (désactivé par défaut, limites de sous-Bots et de profondeur, non hérité, et
  chaque écriture de gestion est inscrite dans un journal d’audit). Les actions à
  sens unique — supprimer un Bot, arrêter ou supprimer un salon, approuver ou
  refuser les demandes de permission des membres d’un salon — restent dans
  l’interface de bureau du propriétaire.

## Fonctionnalités

- **Worktrees et sessions.** Ouvrez un dépôt, créez un worktree sur sa propre
  branche et lancez-y de vraies sessions de harness — autant en parallèle que
  nécessaire. Les sessions tournent dans de vrais PTY (ou en chat structuré) là où
  vit le code : sur des hôtes locaux, WSL ou distants.
- **Revue sur place.** Relisez le diff à côté du terminal, ancrez des notes sur
  des lignes précises et envoyez un prompt Request changes à une session active du
  même worktree. Indexer, désindexer, commit, amend, pull, push et résoudre les
  conflits sans quitter le workbench.
- **Vrai éditeur et aperçus.** Monaco édite les fichiers sur place. Markdown, HTML
  Design Mode, CSV, Office, PDF, images, audio et vidéo s’affichent en aperçu sans
  ouvrir d’autre application.
- **Tous les hôtes dans un seul arbre.** Cet ordinateur, un invité WSL géré et
  d’autres machines enrôlées avec `icodelet` partagent une même barre latérale.
- **Compagnon mobile (aperçu).** Appairez un téléphone pour suivre l’attention
  entre hôtes, répondre en ligne aux permissions et questions, discuter nativement
  et ouvrir la vue Terminal, Changes et Files servie par l’hôte (Changes et Files
  sont en lecture seule ; Terminal se rattache à la session active).
- **Une attention exploitable.** Les lignes de session affichent Working, Needs
  you, Needs permission, Finished, Stopped ou Failed à partir des hooks du
  harness, d’OSC 7501 et des plugins gérés — jamais par lecture de l’écran. Une
  liste Attention regroupe ce qui vous attend, tous projets confondus.
- **Des mises à jour qui ne coupent pas les sessions.** Un gestionnaire de runtime
  indépendant et des démons de session versionnés maintiennent terminaux, ponts de
  chat et processus de harness en vie lors des mises à jour courantes et des
  redémarrages d’hôte. Seul un **Stop & Quit** explicite met fin aux sessions.
- **Local d’abord, auto-hébergé.** L’état est stocké localement sur chaque hôte.
  Pas de service hébergé, pas de télémétrie, et aucun appel d’API de modèle fait
  par iCode.

## Harnesses pris en charge

| Harness | Lancement | Activité | Reprise |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, titre | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, titre | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Plugin TUI géré | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, titre | `--session` |
| **Antigravity** | `agy` | Chat structuré via `agy acp` ; état de cycle de vie en session terminal | `--conversation` / `--continue` |

## Installation

Téléchargez le dernier installateur de bureau depuis la
[page Releases](https://github.com/icodehq/icode-workbench/releases/latest).

| Plateforme | Installateur |
|---|---|
| **Windows x64** | Installateur NSIS (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg ou zip |

Pour l’instant, les builds de release ne sont signés sur aucune plateforme. Les
builds d’aperçu Android et iOS sont décrits dans le [English README](README.md) →
[Mobile companion install (preview)](README.md#mobile-companion-install-preview).
iCode est en pre-1.0 ; les fonctionnalités et les schémas de stockage peuvent
changer d’une version à l’autre.

## Pour aller plus loin

- [English README](README.md) (version de référence)
- [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Contributing](.github/CONTRIBUTING.md) · [Translations](TRANSLATIONS.md)

> Cette traduction est une vue d’ensemble assistée par IA ; en cas de divergence,
> l’anglais fait foi.
