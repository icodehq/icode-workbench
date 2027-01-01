# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <strong>Español</strong> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<h2 align="center">Bots dentro de tu workbench de agentes.</h2>

<p align="center">
  Código abierto. Trae tu propio Claude Code, Codex, OpenCode, Pi o Antigravity — en
  este equipo, en WSL o en cualquier host registrado. Añade Bots con rol,
  instrucciones y espacio de trabajo propio; mete varios en una sala de grupo con
  una línea de tiempo y un espacio de trabajo compartidos, donde se pasan trabajo
  entre ellos y envían workers de repositorio que reportan de vuelta. Después revisa
  cada diff y toma tú la decisión final.
</p>

> Esta es una descripción general traducida con ayuda de IA. El contenido completo
> y la referencia autoritativa están en el [English README](README.md).

## Bots y salas de grupo

- **Bots** — compañeros permanentes con rol, instrucciones, espacio de trabajo
  propio y chat propio. Crea uno con **New bot** (el botón **+** de la barra
  lateral **Bots**) y elige harness, proveedor, modelo, modo de permisos e
  instrucciones en **Bot settings**.
- **Bot Chat** — comparte transcripción, compositor, adjuntos, menciones `@` y
  controles de cola con el chat de worktree, y añade la cabecera del Bot, los
  paneles **Activity** y **Files**, y tarjetas de worker.
- **Salas de grupo** — una conversación compartida entre varios Bots, con una sola
  línea de tiempo y un solo espacio de trabajo. Se elige quién responde:
  **Coordinator** (el respondedor por defecto cuando un mensaje no menciona a
  nadie), **All bots** o **Only when mentioned**. Las menciones `@` permiten
  pasarse trabajo sin límite de respuestas ni de profundidad de traspaso; las
  peticiones de permiso y preguntas se reúnen en un panel de aprobación con
  selector de miembro.
- **Espacio de trabajo y archivos compartidos** — cada sala tiene una carpeta
  compartida en su host. La barra lateral derecha tiene tres pestañas: **Items**,
  **Members** y **Files**. Files muestra el espacio compartido junto al de cada
  miembro, con enlaces según quién escribió y vistas previas de imagen, audio y
  vídeo en línea.
- **Workers de repositorio** — un Bot puede delegar trabajo de código en un worker
  en lugar de editar archivos él mismo. Cada worker es una sesión de chat normal
  en su propio worktree de Git gestionado; un Bot puede tener hasta cuatro workers
  activos a la vez. Un worker iniciado en un worktree nuevo se limpia
  automáticamente cuando lleva 24 horas en estado final (completado, fallido o
  detenido) y el host confirma que la rama está fusionada, el checkout está
  limpio y ninguna sesión activa lo usa. Los workers iniciados en un worktree
  existente nunca se limpian automáticamente. Las preguntas y peticiones de
  permiso de un worker se fijan para ti y despiertan al Bot que lo envió: el Bot
  puede responder preguntas (salvo las marcadas como solo para personas) y denegar
  permisos; solo puede permitir una vez si activas **Coordinator approvals** para
  ese Bot. Permitir para toda la sesión es siempre decisión de una persona.
- **Gestión de Bots por CLI (`icodectl`)** — todos los chats de Bot tienen
  `icodectl` disponible mediante la variable de entorno `ICODE_CLI_COMMAND`. Solo
  un Bot al que concedas explícitamente **Can manage bots** puede gestionar otros
  Bots y salas, y solo en su propio host y dentro de sus permisos (desactivado por
  defecto, con límites de sub-Bots y profundidad, no heredado, y cada escritura de
  gestión queda en un registro de auditoría). Las acciones irreversibles —borrar
  un Bot, detener o borrar una sala, aprobar o denegar peticiones de permiso de
  miembros de la sala— siguen en la interfaz de escritorio del propietario.

## Funciones

- **Worktrees y sesiones.** Abre un repositorio, crea un worktree en su propia
  rama y ejecuta sesiones reales de harness dentro, tantas en paralelo como
  quieras. Las sesiones corren en PTYs reales (o chat estructurado) donde está el
  código: en hosts locales, WSL o remotos.
- **Revisión en el sitio.** Revisa el diff junto al terminal, ancla notas a líneas
  exactas y envía un prompt de Request changes a una sesión activa del mismo
  worktree. Prepara, confirma, haz amend, pull, push y resuelve conflictos sin
  salir del workbench.
- **Editor real y vistas previas.** Monaco edita archivos en el sitio. Markdown,
  HTML Design Mode, CSV, Office, PDF, imágenes, audio y vídeo se previsualizan sin
  abrir otra app.
- **Todos los hosts en un solo árbol.** Este equipo, un invitado WSL gestionado y
  otras máquinas registradas con `icodelet` comparten una barra lateral.
- **Compañero móvil (vista previa).** Empareja un teléfono para seguir la
  atención entre hosts, responder permisos y preguntas en línea, chatear de forma
  nativa y abrir la vista Terminal, Changes y Files servida por el host (Changes y
  Files son de solo lectura; Terminal se conecta a la sesión activa).
- **Atención accionable.** Las filas de sesión muestran Trabajando, Te necesita,
  Necesita permiso, Terminado, Detenido o Fallido a partir de hooks del harness,
  OSC 7501 y plugins gestionados, nunca raspando la pantalla. Una lista de
  Attention reúne lo que te necesita entre proyectos.
- **Actualizaciones que no cierran sesiones.** Un gestor de runtime independiente
  y daemons de sesión versionados mantienen vivos terminales, puentes de chat y
  procesos de harness durante actualizaciones habituales y reinicios del host.
  Solo un **Stop & Quit** explícito cierra las sesiones.
- **Local-first, autoalojado.** El estado vive localmente en cada host. No hay
  servicio alojado, ni telemetría, ni llamadas a API de modelos desde iCode.

## Harnesses compatibles

| Harness | Lanzamiento | Actividad | Reanudar |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, título | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, título | `resume` / `resume --last` |
| **OpenCode** | `opencode` | Plugin TUI gestionado | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, título | `--session` |
| **Antigravity** | `agy` | Chat estructurado vía `agy acp`; estado de ciclo de vida en sesiones de terminal | `--conversation` / `--continue` |

## Instalación

Descarga el instalador de escritorio más reciente desde la
[página de Releases](https://github.com/icodehq/icode-workbench/releases/latest).

| Plataforma | Instalador |
|---|---|
| **Windows x64** | Instalador NSIS (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg o zip |

Por ahora las compilaciones de release no están firmadas en ninguna plataforma.
Las compilaciones de vista previa para Android e iOS se describen en el
[English README](README.md) →
[Mobile companion install (preview)](README.md#mobile-companion-install-preview).
iCode está en pre-1.0; las funciones y los esquemas de almacenamiento pueden
cambiar entre versiones.

## Más información

- [English README](README.md) (fuente autoritativa)
- [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Contributing](.github/CONTRIBUTING.md) · [Translations](TRANSLATIONS.md)

> Esta traducción es una descripción general asistida por IA; si difiere del
> inglés, prevalece el inglés.
