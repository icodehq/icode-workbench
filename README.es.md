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

<h3 align="center">Ejecuta una flota de agentes. Conserva el juicio.</h3>

<p align="center">
  iCode Workbench es el entorno de desarrollo de agentes de código abierto para
  Claude Code, Codex, OpenCode y Pi. Hosts locales, WSL y remotos en un solo
  workbench, con terminales reales y worktrees de Git, y revisión en el checkout
  donde trabajó el agente. Un host independiente posee el terminal: cerrar la
  ventana o salir de la aplicación no detiene a los agentes.
</p>

<p align="center">
  <strong>Sin telemetría. Sin cuenta en la nube. Sin analítica.</strong><br/>
  iCode no tiene servicio alojado, ni ID de instalación, ni endpoint de analítica;
  la aplicación tampoco llama a APIs de modelos.
  <a href="PRIVACY.md">Consulta todas las llamadas salientes →</a>
</p>

## ¿Por qué iCode Workbench?

- **Todas las máquinas, un solo workbench.** Un host local, un invitado WSL
  gestionado y otras máquinas registradas con `icodelet` comparten la misma barra
  lateral. Los agentes se ejecutan donde vive el código.
- **Los worktrees son la unidad de trabajo.** Cada repositorio tiene un checkout
  principal y cualquier número de worktrees de Git gestionados; las sesiones,
  archivos, diffs e historial están vinculados al worktree actual, así el trabajo
  en paralelo nunca edita el mismo checkout.
- **Terminales reales, no una recreación de chat.** Cada sesión es la propia TUI
  del harness en un PTY real, con scrollback, colores, enlaces y avisos de
  permisos intactos. El host independiente posee el proceso, así que cerrar la
  ventana no detiene la sesión.
- **Revisa donde trabajó el agente.** El inspector permanente contiene Changes,
  Files e History; los diffs se abren en pestañas centrales junto a la terminal,
  y puedes preparar, quitar de preparación, descartar, hacer commit, enmendar,
  hacer pull, push, publicar y resolver conflictos sin salir del workbench.
- **Archivos y vistas previas.** El panel Files filtra mientras escribes, ordena por
  nombre, tipo o fecha de modificación, delimita por carpeta, oculta archivos
  ignorados u ocultos, sigue los cambios en vivo y permite arrastrar archivos o
  carpetas desde el sistema para subirlos por partes (con cancelar, reintentar y
  deshacer); el menú de una carpeta abre una pestaña de terminal normal. HTML,
  Markdown, CSV/TSV, Office, PDF, imágenes, audio y vídeo se previsualizan en el
  workbench, y HTML incluye Design Mode para anotar elementos.

- **Estado sin scraping.** Los hooks de Claude Code, el plugin TUI gestionado de
  OpenCode y el estado nativo OSC 7501 de Codex y Pi alimentan la actividad:
  trabajando, te necesita, necesita permiso, terminado, detenido o fallido. La
  fila de sesión muestra un punto de estado y una sola línea; la lista Attention
  reúne las sesiones que requieren tu intervención.
- **Local-first, autoalojado.** El estado vive en SQLite en cada host; no hay
  servicio alojado, ni telemetría, y iCode no llama a APIs de modelos. Tu harness
  conserva sus credenciales y habla con el endpoint que configuraste.
- **Escritorio y navegador, los mismos datos.** La aplicación de escritorio
  incorpora el host y la API; el mismo cliente web puede servirse desde
  `icode-api`, con inicio de sesión en el navegador, diseño móvil adaptable y
  roles de administrador/miembro.

## Harnesses compatibles

| Harness | Fuente de actividad | Reanudar |
|---|---|---|
| **Claude Code** | Hooks gestionados, OSC 7501, título de terminal | `--resume` / `--continue` |
| **Codex** | OSC 7501, título de terminal | `resume` / `resume --last` |
| **OpenCode** | Plugin TUI gestionado | `--session` / `--continue` |
| **Pi** | OSC 7501, título de terminal | `--session` |

La detección es tri-estado y consciente del objetivo: disponible, no disponible
tras una prueba real, o un fallo de detección reintentable. Un CLI instalado en
Windows pero ausente dentro de una distribución WSL se informa correctamente. Una
sesión iniciada explícitamente con **Start without prompts** usa el modo no
interactivo propio de ese harness; iCode nunca responde un aviso de permisos.

## Instalación

Descarga el instalador más reciente desde la
[página de Releases](https://github.com/icodehq/icode-workbench/releases/latest):

| Plataforma | Artefactos |
|---|---|
| **Windows x64** | Instalador NSIS (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg o zip |

Ajustes → Actualizaciones permite comprobar, descargar e instalar una nueva
versión; en Windows la actualización se instala en silencio y reinicia iCode
automáticamente. iCode sigue en pre-1.0: las funciones y los esquemas de
almacenamiento pueden cambiar entre versiones.

## Compilar desde el código fuente

**Requisitos:** Node 24.x (`.nvmrc` fija 24.15.0), Corepack con pnpm 11.16.0, Go
1.26, Git y al menos un harness en `PATH`. Linux también necesita
`build-essential` y `python3`; macOS necesita Xcode Command Line Tools.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # o win / mac
```

## Estado

iCode Workbench está en desarrollo activo e itera rápidamente. Las funciones, los
esquemas de almacenamiento y el empaquetado pueden cambiar entre versiones. Usa
buenas prácticas de Git en trabajo real y consulta el
[registro de cambios](CHANGELOG.md) antes de actualizar.

> Esta es una traducción resumida. El [README en inglés](README.md) es la fuente
> autorizada y contiene todos los detalles.

[English README](README.md) · [Contribuir](.github/CONTRIBUTING.md) ·
[Seguridad](SECURITY.md) · [Traducciones](TRANSLATIONS.md) · [Registro de cambios](CHANGELOG.md)
