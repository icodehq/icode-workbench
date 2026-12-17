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

<h3 align="center">Execute uma frota de agentes. Mantenha o julgamento.</h3>

<p align="center">
  O iCode Workbench é o ambiente de desenvolvimento de agentes open source para
  Claude Code, Codex, OpenCode e Pi. Hosts locais, WSL e remotos em um único
  workbench, com terminais reais e worktrees do Git, e revisão no checkout onde o
  agente trabalhou. O terminal é mantido por um host independente: fechar a janela
  ou sair do aplicativo não interrompe o agente.
</p>

<p align="center">
  <strong>Sem telemetria. Sem conta na nuvem. Sem análise.</strong><br/>
  O iCode não tem serviço hospedado, ID de instalação nem endpoint de análise; o
  aplicativo também não chama APIs de modelo.
  <a href="PRIVACY.md">Veja todas as chamadas externas →</a>
</p>

## Por que iCode Workbench?

- **Todos os hosts em um único workbench.** Um host local, um guest WSL gerenciado e
  máquinas remotas registradas com `icodelet` compartilham a mesma barra lateral. Os
  agentes rodam onde o código está.
- **Worktrees são a unidade de trabalho.** Cada repositório tem um checkout principal
  e qualquer número de worktrees Git gerenciados; sessões, arquivos, diffs e histórico
  ficam vinculados ao worktree aberto, então o trabalho em paralelo nunca altera o
  mesmo checkout.
- **Terminais reais, não uma interface de chat reimplementada.** Cada sessão é o
  próprio TUI do harness, rodando em um PTY real, com scrollback, cores, links e
  prompts de permissão preservados. O host independente mantém o processo, então a
  sessão continua rodando depois que a janela é fechada.
- **Revise onde o agente trabalhou.** O inspetor permanente mostra Changes, Files e
  History; os diffs abrem em abas centrais ao lado do terminal, e é possível fazer
  stage, unstage, descartar, commit, amend, pull, push, publicar e resolver conflitos
  sem sair do workbench.
- **Arquivos e pré-visualizações.** O painel Files filtra enquanto você digita,
  ordena por nome, tipo ou data de modificação, delimita por pasta, oculta arquivos
  ignorados ou ocultos, acompanha mudanças em tempo real e aceita arrastar arquivos
  ou pastas do sistema para enviar em partes (com cancelar, tentar novamente e
  desfazer); o menu de uma pasta abre uma aba de terminal comum. HTML, Markdown,
  CSV/TSV, Office, PDF, imagens, áudio e vídeo abrem em pré-visualização no
  workbench, e HTML tem Design Mode para anotar elementos.

- **Status sem scraping de tela.** Hooks do Claude Code, o plugin TUI gerenciado do
  OpenCode e o status nativo OSC 7501 de Codex e Pi alimentam o estado de atividade:
  trabalhando, precisa de você, precisa de permissão, concluída, parada ou falhou. A
  linha da sessão mostra um ponto colorido e uma linha de status, e a lista Attention
  reúne as sessões que precisam de ação.
- **Local-first e auto-hospedado.** O estado fica em SQLite em cada host; não há
  serviço hospedado, telemetria, e o iCode não chama APIs de modelo. O harness mantém
  suas próprias credenciais e se conecta ao endpoint que você configurou.
- **Desktop e navegador, os mesmos dados.** O aplicativo desktop incorpora o host e a
  API; o mesmo cliente web também pode ser servido pelo `icode-api`, com login pelo
  navegador, layout mobile e papéis de administrador/membro.

## Harnesses suportados

| Harness | Fonte de atividade | Retomar |
|---|---|---|
| **Claude Code** | Hooks gerenciados, OSC 7501, título do terminal | `--resume` / `--continue` |
| **Codex** | OSC 7501, título do terminal | `resume` / `resume --last` |
| **OpenCode** | Plugin TUI gerenciado | `--session` / `--continue` |
| **Pi** | OSC 7501, título do terminal | `--session` |

A detecção é de três estados e considera o alvo: disponível, indisponível após uma
sondagem real, ou uma falha de detecção que permite nova tentativa. Um CLI instalado no Windows mas
ausente dentro de uma distribuição WSL é diferenciado corretamente. Uma sessão
iniciada explicitamente com **Start without prompts** usa o modo não interativo do
próprio harness; o iCode nunca responde a um prompt de permissão por você.

## Instalação

Baixe o instalador mais recente na
[página de Releases](https://github.com/icodehq/icode-workbench/releases/latest):

| Plataforma | Artefatos |
|---|---|
| **Windows x64** | Instalador NSIS (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg ou zip |

Em Configurações → Atualizações, é possível verificar, baixar e instalar uma nova
versão; no Windows, a atualização é instalada silenciosamente e o iCode reinicia. O
iCode ainda está em pre-1.0: recursos e esquemas de armazenamento podem mudar entre
versões.

## Compilar a partir do código-fonte

**Requisitos:** Node 24.x (o `.nvmrc` fixa 24.15.0), Corepack com pnpm 11.16.0, Go
1.26, Git e pelo menos um harness no `PATH`. No Linux, também são necessários
`build-essential` e `python3`; no macOS, o Xcode Command Line Tools.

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

## Status

O iCode Workbench está em desenvolvimento ativo e iterando rapidamente. Recursos,
esquemas de armazenamento e empacotamento podem mudar entre versões. Use boas práticas
de Git em trabalho real e consulte o [changelog](CHANGELOG.md) antes de atualizar.

> Esta é uma visão geral traduzida. O README em inglês é a fonte autoritativa; para os
> detalhes completos, consulte o [English README](README.md).

[English README](README.md) · [Contribuir](.github/CONTRIBUTING.md) ·
[Segurança](SECURITY.md) · [Traduções](TRANSLATIONS.md) · [Changelog](CHANGELOG.md)
