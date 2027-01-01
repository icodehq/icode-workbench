# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <strong>Português (BR)</strong> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<h2 align="center">Bots dentro do seu workbench de agentes.</h2>

<p align="center">
  Código aberto. Traga seu próprio Claude Code, Codex, OpenCode, Pi ou Antigravity —
  neste computador, no WSL ou em qualquer host registrado. Adicione Bots com papel,
  instruções e workspace próprio; coloque vários numa sala de grupo com uma única
  linha do tempo e um único workspace, onde eles passam trabalho uns para os outros
  e enviam workers de repositório que reportam de volta. Depois revise cada diff e
  dê a palavra final você mesmo.
</p>

> Esta é uma visão geral traduzida com auxílio de IA. O conteúdo completo e a
> referência oficial estão no [English README](README.md).

## Bots e salas de grupo

- **Bots** — colegas persistentes com papel, instruções, workspace privado e chat
  próprio. Crie um com **New bot** (o botão **+** da barra lateral **Bots**) e
  escolha harness, provedor, modelo, modo de permissão e instruções em
  **Bot settings**.
- **Bot Chat** — compartilha transcrição, composer, anexos, menções `@` e
  controles de fila com o chat do worktree, e acrescenta o cabeçalho do Bot, os
  painéis **Activity** e **Files** e cards de worker.
- **Salas de grupo** — uma conversa compartilhada entre vários Bots, com uma única
  linha do tempo e um único workspace. Escolha quem responde: **Coordinator** (o
  respondedor padrão quando a postagem não menciona ninguém), **All bots** ou
  **Only when mentioned**. Menções `@` permitem passar trabalho entre membros sem
  limite de respostas ou de profundidade de repasse; pedidos de permissão e
  perguntas ficam reunidos num painel de aprovação com seletor de membro.
- **Workspace e arquivos compartilhados** — cada sala tem uma pasta de workspace
  compartilhada no host da sala. A barra lateral direita tem três abas: **Items**,
  **Members** e **Files**. Files mostra o workspace compartilhado ao lado do de
  cada membro, com links que indicam quem escreveu e prévias de imagem, áudio e
  vídeo na própria página.
- **Workers de repositório** — um Bot pode entregar o trabalho de código a um
  worker em vez de editar arquivos ele mesmo. Cada worker é uma sessão de chat
  normal no seu próprio worktree Git gerenciado; um Bot pode ter até quatro
  workers ativos ao mesmo tempo. Um worker iniciado num worktree novo tem esse
  worktree limpo automaticamente quando fica 24 horas em estado final (concluído,
  falhou ou parado) e o host confirma que a branch foi mesclada, o checkout está
  limpo e nenhuma sessão ativa o usa. Workers iniciados num worktree existente
  nunca são limpos automaticamente. Perguntas e pedidos de permissão de um worker
  ficam fixados para você e acordam o Bot que o despachou: o Bot pode responder
  perguntas (exceto as marcadas como somente para pessoas) e negar pedidos de
  permissão; só pode permitir uma vez se você ativar **Coordinator approvals**
  para aquele Bot. Permitir para a sessão inteira é sempre decisão de uma pessoa.
- **Gerenciamento de Bots pela CLI (`icodectl`)** — todo chat de Bot tem o
  `icodectl` disponível pela variável de ambiente `ICODE_CLI_COMMAND`. Somente um
  Bot ao qual você conceder explicitamente **Can manage bots** pode gerenciar
  outros Bots e salas, e apenas no próprio host e dentro das próprias permissões
  (desligado por padrão, com limites de sub-Bots e profundidade, não herdado, e
  toda escrita de gerenciamento fica registrada num log de auditoria). Ações sem
  volta — excluir um Bot, parar ou excluir uma sala, aprovar ou negar pedidos de
  permissão de membros da sala — continuam na interface desktop do proprietário.

## Recursos

- **Worktrees e sessões.** Abra um repositório, crie um worktree na própria
  branch e rode sessões reais de harness dentro dele — quantas quiser em paralelo.
  As sessões rodam em PTYs reais (ou chat estruturado) onde o código está: em
  hosts locais, WSL ou remotos.
- **Revisão no lugar.** Revise o diff ao lado do terminal, ancore notas em linhas
  exatas e envie um prompt de Request changes para uma sessão ativa do mesmo
  worktree. Faça stage, unstaged, commit, amend, pull, push e resolva conflitos
  sem sair do workbench.
- **Editor de verdade e prévias.** O Monaco edita arquivos no lugar. Markdown,
  HTML Design Mode, CSV, Office, PDF, imagens, áudio e vídeo são pré-visualizados
  sem abrir outro app.
- **Todos os hosts numa só árvore.** Este computador, um convidado WSL gerenciado
  e outras máquinas registradas com `icodelet` compartilham uma barra lateral.
- **Companheiro móvel (prévia).** Pareie um celular para acompanhar a atenção
  entre hosts, responder permissões e perguntas na própria linha, conversar
  nativamente e abrir a visão Terminal, Changes e Files servida pelo host
  (Changes e Files são somente leitura; Terminal conecta à sessão ativa).
- **Atenção acionável.** As linhas de sessão mostram Trabalhando, Precisa de
  você, Precisa de permissão, Concluído, Parado ou Falhou, a partir de hooks do
  harness, OSC 7501 e plugins gerenciados — nunca por raspagem de tela. Uma lista
  de Attention reúne o que precisa de você entre projetos.
- **Atualizações que não derrubam sessões.** Um gerenciador de runtime
  independente e daemons de sessão versionados mantêm vivos terminais, pontes de
  chat e processos de harness durante atualizações de rotina e reinícios do host.
  Só um **Stop & Quit** explícito encerra as sessões.
- **Local-first, auto-hospedado.** O estado fica localmente em cada host. Não há
  serviço hospedado, telemetria nem chamada a APIs de modelo feita pelo iCode.

## Harnesses suportados

| Harness | Início | Atividade | Retomar |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, título | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, título | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Plugin TUI gerenciado | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, título | `--session` |
| **Antigravity** | `agy` | Chat estruturado via `agy acp`; estado de ciclo de vida em sessões de terminal | `--conversation` / `--continue` |

## Instalação

Baixe o instalador desktop mais recente na
[página de Releases](https://github.com/icodehq/icode-workbench/releases/latest).

| Plataforma | Instalador |
|---|---|
| **Windows x64** | Instalador NSIS (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg ou zip |

Por enquanto as builds de release não são assinadas em nenhuma plataforma. As
builds de prévia para Android e iOS estão descritas no
[English README](README.md) →
[Mobile companion install (preview)](README.md#mobile-companion-install-preview).
O iCode está em pre-1.0; recursos e esquemas de armazenamento podem mudar entre
versões.

## Saiba mais

- [English README](README.md) (fonte oficial)
- [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Contributing](.github/CONTRIBUTING.md) · [Translations](TRANSLATIONS.md)

> Esta tradução é uma visão geral assistida por IA; em caso de divergência, o
> inglês prevalece.
