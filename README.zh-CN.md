<h1 align="center">
  <a href="https://icodehq.vercel.app/"><img src=".github/assets/logo.svg" alt="iCode Workbench" width="48" valign="middle" /></a> iCode Workbench
</h1>

<p align="center">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<h2 align="center">你的智能体工作台，内置 Bot。</h2>

<p align="center">
  开源。带上你自己的 Claude Code、Codex、OpenCode、Pi 或 Antigravity——在这台
  电脑、WSL，或任何已登记的主机上。添加拥有角色、指令和私有工作区的 Bot；把几个
  Bot 放进同一个群聊，共享一条时间线和一个工作区，让它们互相交接工作，并派出会
  回报结果的仓库 worker。然后审查每一处 diff，最终由你拍板。
</p>

<p align="center">
  <a href="https://github.com/icodehq/icode-workbench/stargazers"><img alt="GitHub 星标" src="https://img.shields.io/github/stars/icodehq/icode-workbench?style=flat&color=08C"></a>
  <a href="https://github.com/icodehq/icode-workbench/releases"><img alt="下载量" src="https://img.shields.io/github/downloads/icodehq/icode-workbench/total?style=flat&color=08C"></a>
  <a href="LICENSE"><img alt="许可证：Apache-2.0" src="https://img.shields.io/github/license/icodehq/icode-workbench?style=flat&color=08C"></a>
  <img alt="Harness：Claude Code、Codex、OpenCode、Pi、Antigravity" src="https://img.shields.io/badge/harnesses-5-08C?style=flat">
  <img alt="平台：Windows、Linux、macOS" src="https://img.shields.io/badge/platforms-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-08C?style=flat">
  <img alt="移动端：预览" src="https://img.shields.io/badge/mobile-preview-08C?style=flat">
  <img alt="遥测：无" src="https://img.shields.io/badge/telemetry-none-08C?style=flat">
  <img alt="Version: v0.107.5" src="https://img.shields.io/badge/version-v0.107.5-08C?style=flat">
  <img alt="Pre-1.0" src="https://img.shields.io/badge/status-pre--1.0-orange?style=flat">
</p>

<p align="center">
  <a href="#下载"><strong>下载</strong></a> &nbsp;·&nbsp;
  <a href="#快速开始"><strong>快速开始</strong></a> &nbsp;·&nbsp;
  <a href="#bot-与群聊"><strong>Bot</strong></a> &nbsp;·&nbsp;
  <a href="#功能"><strong>功能</strong></a> &nbsp;·&nbsp;
  <a href="#支持的-harness"><strong>Harness</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/mobile/"><strong>移动端</strong></a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/guides/"><strong>使用指南</strong></a> &nbsp;·&nbsp;
  <a href="#安装"><strong>安装</strong></a> &nbsp;·&nbsp;
  <a href="#架构"><strong>架构</strong></a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><strong>更新日志</strong></a>
</p>

<p align="center">
  <img src=".github/assets/workbench-bots-room.png" alt="iCode Workbench 界面：Bots 侧栏，一个群聊里两位 Bot 成员正在回复并交接工作，旁边是一张仓库 worker 卡片，右侧是 Items、Members 和 Files 侧栏" width="960" />
</p>

<p align="center">
  <sub>拥有自己工作区和聊天的 Bot、共享文件与审批的群聊、会回报结果的仓库 worker——就在智能体已经在用的 worktree、评审、编辑器和终端旁边。</sub>
</p>

<p align="center">
  <sub><strong>同样来自 iCode</strong> · <a href="https://github.com/icodehq/icode-dive"><strong>iCode Dive</strong></a> — Say it. Dive does it. 开源、语音优先的 computer-use harness。 · <a href="https://github.com/icodehq/icode-agent"><strong>iCode Agent</strong></a> — 不会烧光上下文窗口的终端编码智能体。</sub>
</p>

## 下载

从 [GitHub Releases 页面](https://github.com/icodehq/icode-workbench/releases/latest)
或[官网下载页](https://icodehq.vercel.app/workbench/#install)下载最新的桌面安装包。
CI 会从对应 release tag 构建每个版本。

| 平台 | 安装包 |
|---|---|
| **Windows x64** | NSIS 安装包（`.exe`） |
| **Linux x64（WSL2/WSLg）** | AppImage、deb、rpm |
| **macOS x64 / arm64** | dmg 或 zip |

目前所有平台的 release 构建都未签名（签名和公证已禁用）；首次启动时 Windows
SmartScreen 或 macOS Gatekeeper 会给出警告。macOS 上请右键应用并选择**打开**。
Android 与 iOS 预览构建见[移动端伴侣安装](#移动端伴侣安装预览)。

## 快速开始

1. **安装 iCode Workbench**：从上面的下载区选择 Windows、Linux 或 macOS 版本。
   可选：配对预览版移动端伴侣，在外出时处理审批。
2. **确保 `PATH` 中有受支持的 harness**——Claude Code、Codex、OpenCode、Pi 或
   Antigravity。Workbench 运行 harness 本身；它不提供模型 API key，也不替代
   harness 自己的凭据。
3. **在 Workbench 中打开一个仓库**，创建或选择一个 Git worktree。
4. **在该 worktree 中启动会话或任务**，选择你的 harness。隔离的会话运行在自己
   的分支和自己的 worktree 中。
5. **就地工作与评审。** 使用真实终端，检查 Changes、Files 和 History，不用离开
   工作台就能接受、拒绝或请求修改。你不在时，移动端预览可以承接审批。
6. **带一支团队（可选）。** 用**新建 Bot**（**Bots** 侧栏里的 **+** 按钮）创建
   一个 Bot——它有自己的角色、指令、私有工作区和聊天——或者用**新建群聊**开一个
   群聊。在 Bot 聊天（Bot Chat）或群聊里，Bot 可以把仓库 worker 派发到任何已连接的主机，并把
   结果回报到对话里。

第一次接触多智能体工作流？先看下面的[功能](#功能)和 [Bot 与群聊](#bot-与群聊)。

## 语音优先入口：iCode Dive

[iCode Dive](https://github.com/icodehq/icode-dive) 是语音优先的 computer-use
harness，也是面向编码智能体的 Orb。对着屏幕说话，让 Dive 捕获视觉上下文并生成
有依据的 prompt，语音确认后把任务交给你的编码智能体。Workbench 是控制室：你的
智能体在这里运行，最终评审由你把关。

- **看和说：** 活动窗口捕获、策略检查、审批、Confirm Pill 以及语音输入/输出。
- **带着上下文交接：** Orb 把粗略的语音变成有依据的 prompt，附带捕获的视觉上下文，
  交给 Claude Code、Codex、OpenCode、Pi 等编码智能体。
- **独立产品，同一套理念：** 两者都是 Apache-2.0、本地优先、无遥测。各自都能独立
  使用；合在一起则覆盖从语音捕获到最终评审的完整流程。

[下载 Dive](https://github.com/icodehq/icode-dive/releases/latest) ·
[快速开始](https://github.com/icodehq/icode-dive#quick-start) ·
[GitHub](https://github.com/icodehq/icode-dive)

## iCode Workbench 是什么？

**你的智能体工作台，内置 Bot。** iCode Workbench 是一个开源的智能体开发环境
（ADE）：它把你已经在用的 CLI 编码智能体——Claude Code、Codex、OpenCode、Pi 和
Antigravity——原样跑在隔离的 Git worktree 里，横跨你工作的每一台机器。它还带给
你 Bot：拥有角色、指令、私有工作区和自己聊天的常驻队友；几个 Bot 共享一条时间线
和一个工作区、彼此交接工作的群聊；以及 Bot 可以派发到任何已连接主机、并把结果
回报到对话里的仓库 worker。

打开一个仓库，在它自己的分支上创建一个 worktree，然后在里面启动一个或多个真实的
harness 会话。每个会话都是智能体自己的 TUI，运行在真实的 PTY 里——或在 harness
支持时使用结构化的 Chat 会话——保留它自己的凭据、提示词和终端行为。iCode 在它
周围补上环境：本地、WSL 和远程机器统一的一棵主机树；比窗口活得更久的持久终端；
按 worktree 作用域查看 Changes、Files 和 History 的检查器；同一份 checkout 里的
真实编辑器与预览；跨主机协作的 Bot 和群聊；以及来自 harness 而不是靠抓屏得到的
注意力信号。

**状态：v0.107.5。** 桌面应用是主要客户端，运行在 Windows、Linux（包括
WSL2/WSLg）以及 macOS x64/arm64 上。**iCode Mobile（预览）** 为 Android 和 iOS
提供原生 Expo 伴侣应用，连接已配对的桌面端：跨主机的实时注意力、内联处理权限和
提问审批、原生会话聊天，以及由主机提供的 Terminal、Changes 和 Files 工作台外壳。
移动端应用处于预览阶段：CI 构建 Android APK/AAB 和未签名的 iOS 设备构建；目前
签名已禁用。参见[移动端伴侣](#移动端伴侣预览)和[已知限制](#已知限制)。

**iCode 是环境，不是智能体本身。** 它不调用模型 API，也不用一个聊天界面重写来
替代 harness。你的 harness 保留自己的 TUI、凭据和提示词；决定权在你手里。Bot
也遵循同样的规则：它们不会替你回答会话的权限提示，不会自行合并改动，只有你为
某个 Bot 打开**协调者审批**（Coordinator approvals）后，它才能允许一次仓库
worker 的权限请求（整个会话的允许始终由人来做）。

## 为什么选择 iCode Workbench？

- **Bot 与群聊。** 创建拥有自己身份、指令、私有工作区和聊天的常驻队友——然后把
  几个 Bot 放进同一个群聊，主人帖和成员回复共享一条时间线和一个工作区。`@` 提及
  让成员之间交接工作，回复次数和交接深度都没有上限；权限和提问请求汇总在一个
  审批面板里；群聊的 Files 面板把共享工作区和每个成员自己的工作区并排展示。
- **会回报结果的 worker。** Bot 可以用 `icodectl worker` 把仓库工作派发到任何
  已连接主机上的任何仓库。每个 worker 都是自己管理的 Git worktree 里的普通聊天
  会话；当它完成、失败或等待输入时，它的报告会唤醒派发它的 Bot 聊天或群聊——
  你不用盯着任务，最终发言权仍然在你手里。
- **跨平台桌面，一棵主机树。** iCode Workbench 原生运行在 Windows、Linux（包括
  WSL2/WSLg）和 macOS x64/arm64 上。本地主机、托管的 WSL 客户机以及通过
  `icodelet` 登记的其他机器共享同一个侧栏。会话在代码所在的地方运行；应用不关心
  那是哪个平台。
- **以 worktree 为工作单位。** 每个仓库有一个主 checkout，加上任意数量、各自在
  自己分支上的托管 Git worktree。会话、文件、diff 和历史都限定在你打开的那个
  worktree 里，所以并行工作永远不会改到同一份 checkout。
- **真实终端，不是聊天界面重写。** 每个会话都是 harness 自己的 TUI，运行在真实
  PTY 中，滚动回放、颜色、链接和权限提示原样保留。独立的 host 持有进程，所以关闭
  窗口或退出应用不会停止智能体。
- **升级不丢会话。** 独立的每用户运行时管理器和带版本的会话守护进程，让 PTY、
  聊天桥接和 harness 进程在例行升级和主机重启后继续存活；只有显式的**停止并退出**
  （Stop & Quit）才会结束会话。
- **在智能体工作的地方评审。** 检查器持有当前 worktree 的 Changes、Files 和
  History。只要存在批注线程，Changes 顶部就会出现常驻的 **Notes** 栏，而行级评论
  保留在 diff 行内。可以跨文件收集待发评审，把一条请求修改的 prompt 发到同一
  worktree 里正在运行的智能体会话；线程保持为待发送（Pending）、已发送（Sent）、
  已过时（Outdated）或已解决（Resolved），方便再次评审。diff 在终端旁的中央标签
  页打开；暂存、取消暂存、丢弃、提交、修补、拉取、推送、发布和解决冲突都不用离开
  工作台。
- **同一份 checkout 里的真实编辑器与预览。** Monaco 就地编辑文件；Markdown、
  HTML Design Mode、CSV、Office、PDF、图片、音频和视频无需打开其他应用即可预览。
  这不是隔壁文件查看器的样子货。
- **不靠抓屏的注意力。** Claude Code hooks、OpenCode 的托管 TUI 插件，以及
  Codex 和 Pi 原生的 OSC 7501 状态共同驱动会话行和需要关注列表；Antigravity 在
  终端会话里报告生命周期状态，并通过 `agy acp` 流式输出结构化聊天回合。活动状态
  从不改变进程状态，重启后会重置，而不是显示过期的工作状态。
- **离开工位时也能审批。** 移动端伴侣把同样的注意力规则镜像到一个 Inbox，让你
  内联回答权限和提问，并通过证书固定的连接承载聊天、Terminal、Changes 和 Files
  界面。
- **本地优先，自托管。** 状态保存在每台主机本地。没有托管服务、没有遥测，iCode
  也不发起任何模型 API 调用——你的 harness 保留自己的凭据，并连接你配置的端点。
- **桌面与远程主机，同一份数据。** 桌面应用内嵌 host 和 API。同一套 Go 服务器
  也可以为远程主机独立运行，所有客户端共享主机的持久状态。

## 功能

<table>
<tr>
<td width="50%" valign="middle">

### Bot 与群聊

用自然语言问一个 Bot，或者把几个 Bot 放进同一个群聊。每个 Bot 都有自己的角色、
指令、私有工作区和聊天；群聊共享一条时间线和一个工作区，支持 `@` 交接、共享
审批面板，以及会回报结果的仓库 worker。被你显式授予**可管理 Bot**（Can manage
bots）的主管 Bot，可以通过 `icodectl` 招募和管理其他 Bot 与群聊。

[Bot 如何工作 ↓](#bot-与群聊)

</td>
<td width="50%">

  <img src=".github/assets/workbench-bots-room.png" alt="iCode Workbench 里的一个群聊，有几位 Bot 成员：一条主人帖、成员回复、一张 worker 卡片，以及 Items、Members、Files 侧栏" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Worktree 与会话

打开一个仓库，在它自己的分支上切一个 worktree，在里面运行真实的 harness 会话——
需要多少并行都可以。会话运行在代码所在的地方的真实 PTY（或结构化聊天）里，支持
本地、WSL 或远程主机。

[Worktree 与会话 ↓](#项目worktree-与会话)

</td>
<td width="50%">

  <img src=".github/assets/workbench-worktrees.png" alt="一个在自己分支上的 worktree，侧栏里有多个运行中的 harness 会话，中间是终端" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 原地评审

在终端旁审查 diff，把批注锚定到具体的行，并把一条请求修改的 prompt 发到同一
worktree 里正在运行的会话。暂存、取消暂存、提交、修补、拉取、推送和解决冲突都
不用离开工作台。

[原地评审 ↓](#原地评审)

</td>
<td width="50%">

  <img src=".github/assets/workbench-review.png" alt="iCode Workbench：中间是源码 diff，右侧是带 Notes 栏的 Changes 检查器" width="100%" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### 比窗口活得更久的终端

独立的 host 持有每一个 PTY，所以关闭窗口、切换标签页或升级 iCode 都不会停止
智能体。重新打开即可接回同一个运行中的进程，滚动回放完好无损。

[持久终端 ↓](#比窗口活得更久的终端)

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 真实编辑器与预览

Monaco 就地编辑文件。Markdown、HTML Design Mode、CSV、Office、PDF、图片、音频
和视频无需打开其他应用即可预览——全都在智能体工作的同一份 checkout 里。

[编辑器与预览 ↓](#同一份-checkout-里的真实编辑器)

</td>
<td width="50%">

  <img src=".github/assets/workbench-editor.png" alt="Files 检查器与 Monaco 打开一个 TypeScript 模块，旁边的标签栏里还开着一个渲染好的 README 预览标签" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 所有主机，同一棵主机树

这台电脑、托管的 WSL 客户机，以及通过 `icodelet` 登记的其他机器共享同一个侧栏。
会话在代码所在的地方运行；应用不关心那是哪个平台。

[主机 ↓](#一个工作台所有主机)

</td>
<td width="50%">

  <img src=".github/assets/workbench-hosts.png" alt="侧栏显示一台本地主机和一台通过 icodelet 登记的远程主机，以及它们的项目、worktree 和会话" width="100%" />

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 移动端伴侣（预览）

配对一部手机，就能跨主机跟进注意力、内联回答权限和提问请求、原生聊天，并通过
证书固定的局域网连接打开由主机提供的 Terminal、Changes 和 Files 视图——Changes
和 Files 只读，Terminal 接当前会话。

[移动端伴侣 ↓](#移动端伴侣预览)

</td>
<td width="50%">

  <img src=".github/assets/mobile-inbox.png" alt="iCode Mobile 预览：Inbox 里是“需要你现在处理”的审批与提问卡片，以及“工作中”“已完成”的行" width="320" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### 提供商，或使用机器自己的登录

不配提供商时，会话运行在主机机器自己的 CLI 配置上——登录、设置和环境都与 CLI
本身一模一样——也可以为某个会话显式指定提供商来覆盖。提供商密钥留在主机或 API
上，永远不会进入窗口。

[提供商 ↓](#提供商或使用机器自己的登录)

</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 五个一等 harness

Claude Code、Codex、OpenCode、Pi 和 Antigravity 原样运行——带恢复功能的真实
TUI，或经由各 harness 的桥接适配器使用结构化聊天；按主机提供权限模式、harness
能报告多少就显示多少的活动信号，以及可用性检测。

[支持的 harness ↓](#支持的-harness)

</td>
<td width="50%">

  <img src=".github/assets/workbench-harnesses.png" alt="新建会话对话框展开了 Agent 列表，显示这台主机上可用的 Claude Code、Codex、OpenCode、Pi 和 Antigravity" width="100%" />

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### 可行动的 Attention

会话行显示工作中（Working）、需要你（Needs you）、需要权限（Needs permission）、
已完成（Finished）、已停止（Stopped）或失败（Failed），来源是 harness hooks、
OSC 7501 和托管插件——从不靠抓屏。一个 Attention 列表汇总跨项目所有需要你处理的
事情。

[Attention ↓](#可行动的-attention)

</td>
</tr>
<tr>
<td colspan="2" valign="middle">

### 升级不丢会话

独立的运行时管理器和带版本的会话守护进程，让终端、聊天桥接和 harness 进程在
例行升级和主机重启后继续存活。只有显式的停止并退出（Stop &amp; Quit）才会结束
会话。

[更新 ↓](#应用内更新不丢失会话)

</td>
</tr>
</table>

**此外还有：**

- **[通过 CLI 管理 Bot（`icodectl`）](#通过-cli-管理-boticodectl)**：主管 Bot 可以招募和更新 Bot、创建和管理群聊、发帖并回答成员提问——受主人设置的子 Bot 数量和深度上限约束，并写入审计日志；每个 Bot 都能派发仓库 worker。
- **[没有上限的交接](#群聊)**：Bot 可以 `@` 其他 Bot 交接工作；提及和交接总会被调度，没有每条帖子的回复上限、每个成员的回复上限或交接深度限制。
- **[共享工作区与文件索引](#共享工作区文件与审批)**：每个群聊在所在主机上都有一个共享工作区；Files 面板展示共享工作区和每个成员自己的工作区，带写入者感知的链接和内联媒体预览。
- **[Prompt Sprite 身份标识](#bot)**：12 个终端字形角色 × 6 种哑光点缀色，确定性默认值，单层选择器，身份在侧栏行、回复头部、成员列表和群聊标记之间保持同步。
- **Bot 聊天与群聊里的图片粘贴**：把截图直接粘贴进 Bot 聊天或群聊；它会随帖子保存并内联渲染。
- **[随时随地的审批](#移动端伴侣预览)**：移动端 Inbox 在各已配对桌面之间镜像需要你处理的请求，支持内联回答；终端类条目左滑关闭。
- **[Notes 栏 → 请求修改](#原地评审)**：收集锚定在 diff 上的批注，并把一条评审 prompt 发到同一 worktree 里正在运行的会话；线程保持待发送、已发送、已过时或已解决。
- **[丰富的预览](#同一份-checkout-里的真实编辑器)**：HTML Design Mode、支持 KaTeX 和 Mermaid 的 Markdown、可内联编辑单元格的 CSV、Office 查看器、PDF，以及流式音频/视频。
- **拖拽上传**：把文件或文件夹从操作系统拖进 worktree，支持分块上传、进度、取消、重试和一步撤销。
- **持久终端**：独立的 host 持有 PTY；会话在关闭窗口、主机重启和例行升级后依然存活。
- **本地、WSL 和远程主机**：用 `icodelet` 登记更多机器，在同一个侧栏里查看它们。
- **开源、无遥测**：Apache-2.0，本地优先；[PRIVACY.md](PRIVACY.md) 列出每一次对外请求，CI 会拦截任何分析 SDK。
- **以及更多更多**：我们发布得很频繁，[更新日志](CHANGELOG.md) 才是真正的功能清单。

## Bot 与群聊

Bot 是 Workbench 里的常驻队友。每个 Bot 都有自己的身份、指令、harness 设置、
私有工作区和聊天。把几个 Bot 放进一个群聊，它们共享一条时间线和一个工作区：你
发帖、Bot 回复，Bot 之间还可以用 `@` 提及互相交接工作。当 Bot 需要改代码时，它
可以把仓库 worker 派发到任何已连接的主机，并把结果回报到对话里。

### Bot

Bot 是某台主机上的队友，在项目 worktree 之外拥有自己的私有工作区文件夹。它在
拥有其工作区的那台主机上运行，harness、提供商、模型、权限模式和操作指令都在
**Bot 设置**里选择。当 harness 支持时，指令会追加到智能体的系统提示词里。Bot
设置里的模型和指令应用到新聊天；每个聊天保留它启动时使用的模型。

- **身份** —— 每个 Bot 都有一个 Prompt Sprite（12 个终端字形角色之一，配 6 种
  哑光点缀色之一），加上名字和角色。新建 Bot 会推荐一个确定性的精灵；你可以在
  精灵选择器里换一个，同一个精灵会跟着 Bot 出现在侧栏行、回复头部、成员列表和
  群聊标记里。
- **主对话** —— 每个 Bot 打开后进入 Bot 聊天，带 Bot 的身份头部以及 **Activity** 和
  **Files** 面板。可以从工作区头部或侧栏行停止或恢复。把 Bot 切换到另一个
  harness 时会先询问，然后停止并归档当前聊天，在新的 harness 上启动一个新聊天；
  已有的群聊席位保持它们正在使用的 harness。
- **私有工作区** —— Bot 的文件放在它所在主机上的专用工作区文件夹里。在 **Files**
  面板里浏览和预览；图片、音频和视频就地播放。
- **Bot 侧栏** —— Bot 和群聊位于侧栏的 **Bots** 分区，带实时状态、一层文件夹
  （名称、图标、折叠和聚合状态点）、拖拽排序和行菜单。

### Bot 聊天

打开一个 Bot 就能直接和它对话。Bot 聊天与 worktree 聊天共用同一套转录、输入框、
附件、`@` 提及、请求卡片、队列控件、后台任务面板和文件查看器；Bot 额外多了身份
头部、**Activity** 和 **Files** 面板，以及 worker 卡片。

- 回合会流式输出推理、工具调用、编辑和子智能体行；权限请求和提问内联出现，并在
  面板里留下持久回执。
- 输入框支持附件、图片粘贴、`@` 提及选择，以及可**插话**（Steer）、**立即发送**
  （Send now）、编辑、删除和暂停/恢复的排队 prompt。
- 每个 Bot 聊天都能通过 `ICODE_CLI_COMMAND` 环境变量拿到 `icodectl` 命令行，外加
  一份简短的使用指南，所以你可以用自然语言让 Bot 派发编码工作。只有被你显式
  授予**可管理 Bot**（Can manage bots）的 Bot 才会额外拿到 Bot 和群聊的管理命令。

### 群聊

群聊是一场由 Bot 成员参与的共享对话。主人帖和成员回复位于同一条时间线上；每个
成员在群聊里有一个席位会话，每个回合都运行在该成员自己的 harness、提供商、模型
和权限模式上。群聊可以包含来自其他已连接主机的 Bot，但至少需要有一名成员在群聊
所在的主机上。

- **谁来回复** —— 选择**总管**（Coordinator，帖子没有提任何人时的默认回复者）、
  **所有 Bot**（All bots）或**仅在被 @ 时**（Only when mentioned）。输入框会显示
  实时受众和 `@` 选择；引用回复会自动指向被引用的成员。
- **交接** —— 任何成员都可以 `@` 另一个成员来交接工作。提及和交接总会被调度；
  每条帖子的回复数、每个成员的回复数或交接深度都没有上限。
- **命令** —— 内容为 `/compact [instructions]` 的帖子（前面可选带 `@成员` 提及）
  会向这些成员发送压缩命令；命令后面的文字用来引导摘要。
- **队列与停止** —— 停止某个成员会取消它当前活跃的回合，而排在队列里的回合保持
  暂停；停止整个群聊会取消活跃回合但保留排队回合，新帖子仍可继续发布。恢复后会
  投递排队的回合，不会丢失历史。
- **审批** —— 来自成员的权限请求和提问汇总在带成员切换器的多成员审批面板里；
  回答直达主机，并留下持久回执。

### 共享工作区、文件与审批

每个群聊在群聊所在主机上都有一个共享工作区文件夹。右侧栏有三个标签页：

- **Items** —— 需要你处理的请求、worker、后台任务和最近活动，可按成员筛选。
- **Members** —— 成员精灵、角色、在线状态、总管选择和**停止成员**（Stop member）。
- **Files** —— 共享工作区以及每个成员自己的工作区，带写入者感知的链接；图片、
  音频和视频就地预览。

群聊头部显示群聊标记（`{ }` 之间最多三个成员精灵）、状态和回复模式。从群聊派发
的仓库 worker 会以卡片形式出现在发起它的回合之下（也会出现在群聊的 worker 条
里），跟进报告会唤醒整个群聊。

### 代码仓库 worker

Bot 可以把编码工作交给仓库 worker，而不是自己直接改文件。worker 是运行在自己
管理的 Git worktree 里的普通聊天会话，使用该 Bot 的 harness、提供商、模型和
权限模式。

- `worker start` 可以在任何已连接主机上的任何仓库里运行任务。给它一份完整的
  brief；worker 会在新的 worktree（或用 `--worktree` 指定的已有 worktree）里
  工作，默认分支为可读的 `icode/<title-slug>`。
- 每个 Bot 最多同时有四个活跃 worker。`worker list`、`show`、`read`、`send`、
  `stop` 和 `cleanup` 用来跟进或收尾；跟进会恢复同一个会话和 worktree。
  `worker answer`、`approve`、`deny` 和 `defer` 用来处理等待中的 worker 的提问
  或权限请求。
- 当 worker 完成、失败或等待输入时，它的报告会唤醒派发它的 Bot 聊天或群聊，
  worker 会以卡片形式出现在转录里。在新建 worktree 里启动的 worker，在进入终态
  （已完成、失败或已停止）满 24 小时后，其 worktree 会被自动清理——前提是主机
  确认分支已合并、checkout 干净、且没有活跃会话在使用它。在已有 worktree 里启动
  的 worker 永远不会被自动清理。
- worker 使用可吊销的 Bot 作用域 CLI token 认证；删除 Bot 或移除它所在的主机，会
  停止它的活跃 worker 并吊销其 token。
- worker 的提问和权限请求都会固定给你，并唤醒派发它的 Bot。Bot 可以回答 worker
  的提问（标记为仅限本人处理的请求除外），也可以拒绝权限请求；只有你为这个 Bot
  打开**协调者审批**（Coordinator approvals）后，它才能允许一次权限请求。整个
  会话的允许始终由人来决定。

### 通过 CLI 管理 Bot（`icodectl`）

每个 Bot 聊天都能用 `icodectl`（WSL 和远程主机上有 `icodelet bot-cli` 作为回退），
使用该聊天自己的 Bot 作用域 token 认证。

- **主管能力** —— 只有在 Bot 设置里被显式授予**可管理 Bot**（Can manage bots）的
  Bot 才能管理其他 Bot 和群聊。该能力默认关闭，对子 Bot 数量和深度有限制，不会
  被招募来的 Bot 继承，且每一次管理写入都会记入审计日志。被招募的 Bot 继承主管的
  harness、提供商和模型，只能使用主管的权限模式或更严格的模式；**协调者审批**
  始终从关闭开始，被招募的 Bot 不能再招募或管理 Bot。
- **命令** —— `icodectl me`（能力、上限、血统）；
  `bot list|show|create|update|chats|read`（`chats` 和 `read` 是只读的，且限于
  主管自己所在的主机）；
  `group list|show|create|update|add-member|remove-member|post|turn retry|steer|send-now|respond --answer`。
- **上限** —— 主管只能在自己的主机上、在自己权限范围内管理 Bot 和群聊。不可逆
  操作（one-way-door）——删除 Bot、停止或删除群聊、批准或拒绝群聊成员的权限请求，
  以及更改权限模式、harness、提供商、工作区或协调者审批——仍然保留在主人的桌面
  界面里。

## 深入介绍

### 一个工作台，所有主机

侧栏是一棵树：**主机 → 项目 → worktree → 会话**。主机可以是这台机器、托管的 WSL
发行版，或运行 `icodelet` 的另一台机器。主机行显示在线状态；项目行显示准备状态；
worktree 行显示分支和生命周期；会话行显示 harness、标题、实时状态和智能体活动。
Projects 上方的 **Bots** 分区放着 Bot 和群聊；参见 [Bot 与群聊](#bot-与群聊)。

主机、项目、worktree 和会话可以在各自层级内拖拽重排，右键菜单的**上移** / **下移**
覆盖键盘和触控操作。顺序按客户端记住。主 worktree 始终排在最前。

### 项目、worktree 与会话

可以通过打开已有的 checkout、克隆 URL 或初始化一个文件夹（包括它的首次提交）来
添加项目。仓库可以位于任何已登记的主机上。

- **主 checkout** —— 仓库自己的工作副本，始终可用并标记为主 checkout。
- **托管 worktree** —— 从任意 base ref 在新分支上创建，包括可搜索列表里的本地和
  远程分支。每个 worktree 都是一个带自己标签栏的工作区。
- **会话** —— 在一个 worktree 里运行一个或多个真实的 harness 会话。新建会话对话框
  默认使用机器自己的 CLI 配置，只有在你显式选择时才会覆盖提供商。
- **移除** —— 移除 worktree 或仓库前会先预览未提交的文件和未合并的提交。移除带有
  会话的 worktree 会先停止运行中的会话并一并删除它们的记录，并提前告诉你有几个。

### 比窗口活得更久的终端

独立的 host 持有每一个 PTY、终端模拟和退出真相。关闭窗口、切换标签页或退出应用
都不会停止智能体；重新打开会接回同一个运行中的进程。会话保留自己的滚动回放和
备用屏幕状态。终端输出里的链接可以点击：HTTP(S) URL、OSC 8 超链接和校验过的
worktree 文件路径会通过一个紧凑的操作浮层打开，Cmd/Ctrl 点击直接打开，文件路径
则跳到编辑器里的对应行。

### 原地评审

常驻检查器的作用域是当前 worktree：

- **Changes** —— 状态、已暂存/未暂存分组、每个文件的增删行数、批注线程数量徽标、
  带修补选项的提交输入框，以及 fetch、pull、push、publish、merge 和冲突合并等
  操作。checkout 状态如实报告，包括进行中的操作。
  - **Notes 栏** —— 只要 worktree 里有评审线程，它就会出现在文件列表上方，不依赖
    任何可关闭的编辑器标签。它按文件分组未解决的线程，折叠已解决和已过时的线程，
    复制或清空批注，并为 worktree 里选定的运行中智能体会话提供**完成评审 → 请求
    修改**（Finish review → Request changes）。聊天会话忙碌时排队；终端智能体空闲
    时收到一次带括号粘贴的提交。线程保持待发送、已发送、已过时或已解决，供再次
    评审。
  - **行内评审 + 所有变更** —— 行级线程留在 diff 行上，配 ReviewBar 批注索引；
    **所有变更** 把所有改动过的文件堆叠展示，每个文件的 Viewed 标记在文件 diff
    变化时重置。关闭所有变更不会影响任何线程和 Notes 栏。
- **Files** —— 实时的 worktree 文件树，支持内联过滤、紧凑的单子文件夹链、按名称/
  类型/修改时间排序、文件夹作用域面包屑、被忽略文件和点文件的开关、分页文件夹和
  记住的树状态。可以把文件复制到系统剪贴板以便在资源管理器/Finder 里使用，也可
  用 Ctrl/Cmd+V 粘贴文件，与本地、WSL 和远程主机上的拖放共用同一套上传进度、
  取消、重试和撤销流程。支持新建、重命名、复制、移动、移到回收站、恢复、在系统
  中显示和撤销；把文件或文件夹从操作系统拖进来即可分块上传，不覆盖已有名称，带
  进度、取消、重试和一步撤销；从文件夹的右键菜单可以在普通终端标签页里打开它。
- **History** —— 分页的提交记录和单文件历史。

检查器可以调整大小，支持鼠标或方向键切换标签页，并通过同一份 Git 状态让 Changes
和 Files 保持同步。diff 在终端旁的中央标签页打开。可以按文件、文件夹或 hunk
暂存/取消暂存；按文件或文件夹丢弃。不用离开编辑器就能打开文件相对 HEAD 的快速
diff、查看行内 blame，或跳到它的历史。

### 同一份 checkout 里的真实编辑器

文件以预览标签打开，双击或开始输入后会被保留。全宽编辑器是 Monaco：语法高亮、
快速 diff、行内 blame、文件历史、保存，以及外部改动重载。搜索结果和快速打开
（`Ctrl/Cmd+P`）在中央打开。未保存的缓冲区通过热退出在普通重启后依然保留。

标签页还会尽量渲染内容，而不是显示字节。HTML 和 HTM 文件在带 Source 切换的沙箱
预览里打开；相对资源只通过限定在页面所在文件夹的预览授权加载，外部网络请求被
阻止，保存的修改会自动重载页面。Design Mode 可以点选页面里的元素，给变更请求或
提问做标注，并把批注复制为 Markdown 或插入聊天输入框。桌面端预览运行在独立的
Electron webview 里，拥有自己的持久 origin。

Markdown 以 GitHub 风格预览打开，支持 GFM 表格、任务列表、脚注、KaTeX 数学公式、
Mermaid 图表和可复制代码，并带用于编辑的 Source 切换。CSV 和 TSV 文件以虚拟化
表格打开，支持固定表头、分隔符探测、内联单元格编辑、键盘导航、单元格复制和
Source 切换；编辑只重写发生变化的记录，保留未改动的引号和行尾。图片就地预览
（SVG 保留可编辑的源码视图），PDF 在只读查看器里打开，支持连续滚动、文本选择、
查找、缩放、适合宽度和翻页。PDF 页面以有界区间从主机流式传输，大文档无需整份
复制即可打开；表单只读渲染。

Word、Excel 和 PowerPoint 文件以只读预览打开：DOCX 支持页面布局、缩放和查找；
XLSX/XLSM/XLSB/XLS/ODS 支持工作表标签和虚拟化网格；PPTX/PPTM/PPSX/PPSM/POTX/
POTM 支持幻灯片导航、缩放和查找。预览上限为 64 MiB，永不运行宏；其他二进制文件
提供在外部打开、另存一份或下载。

音频和视频文件（mp3、wav、m4a、aac、ogg/oga、flac、opus、mp4/m4v、mov、webm）
用原生控件就地播放。媒体通过 HTTP range 流式传输，所以拖动进度立即生效，大文件
不会被整份复制；音量、位置和播放速度按预览标签分别记住。编解码支持取决于 Electron
运行时，不支持的文件保留同样的在外部打开 / 另存一份 / 下载回退。

### 可行动的 Attention

会话行显示一个彩色状态点加一行状态：**Working · 工具名**、**Needs you**、
**Needs permission**、**Needs an answer**、**Finished**、**Finished with errors**、
**Stopped** 或 **Failed**（带真实退出码）。未读活动会被强调显示。树上方的
**Attention** 列表汇总跨项目等待中、未读和失败的会话；打开会话即标记为已读，失败
或意外退出可以确认并忽略。Bot 和群聊使用自己的状态词表——Working、Waiting、
Idle、Stopped、Offline——理念相同：状态来自运行时，从不靠抓屏。

每个会报告状态的 harness 使用同一套活动词表。来源因 harness 而异：

| Harness | 活动来源 | 细节 |
|---|---|---|
| Claude Code | 托管 hooks（2.1.63+）+ 原生 OSC 7501 + 标题 | 工具名、权限与提问等待、回合结果 |
| Codex | 原生 OSC 7501 + 标题 | 工作中 / 需要你 / 已完成；无工具名 |
| OpenCode | 托管 TUI 插件 | 工作中、权限与提问等待、回合结果 |
| Pi | 原生 OSC 7501（1.1.0+，`PI_PROGRAM_STATUS=1`） | 工作中 / 需要你 / 已完成；压缩不算回合 |
| Antigravity | 生命周期状态；通过 `agy acp` 的结构化聊天回合 | 终端会话只报告生命周期状态；聊天里的权限与提问等待以审批卡片呈现 |

### 移动端伴侣（预览）

`mobile/` 应用是面向已配对桌面的 Expo React Native 伴侣。它是一个原生客户端，
不是缩小版的网页：

- **配对一次，固定密钥。** 在桌面端打开**设置 → Mobile**；它会启动一个独立的 TLS
  移动端监听（默认关闭；管理 API 仍然只监听回环地址）并显示一次性二维码。手机
  证明自己持有设备密钥，固定桌面证书，并把作用域设备 token 存进 Keychain /
  Android Keystore。
- **跨主机的 Inbox。** 与桌面端相同的注意力规则，在每个已配对桌面之间汇总需要
  权限、需要回答、工作中、已完成、失败和已忽略的状态。权限和提问请求可以内联
  回答；终端类条目左滑关闭。
- **原生会话聊天。** 流式转录、可折叠的推理与工具行、绿/红文件编辑 diff 卡片、
  内联请求卡片、带插话/立即发送/移除和暂停/恢复的排队 prompt、停止、附件、`@`
  文件提及和 `/` 命令。
- **主机提供的工作台外壳。** Terminal、Changes 和 Files 在主机提供的沙箱视图里
  打开，通过固定连接桥接，并且只读白名单限定在当前 worktree 和会话终端。Changes
  显示 git 状态和统一 diff；Files 可浏览和预览；Terminal 带原生按键栏。
- **预览可用性。** CI 构建 Android APK/AAB 和未签名的 iOS 设备应用；目前签名已
  禁用。Android 构建是 **GMS-free** 的——不依赖 Google Play Services、Firebase 或
  ML Kit：二维码扫描和本地通知使用小型内置模块，CI 会拒绝包含 Google Android
  组件的 APK。这让华为/EMUI、AOSP 和去 Google 化的手机也能使用。配对以局域网为
  先，本地通知仅在前台生效，目前没有远程中继；外壳的 Changes 和 Files 视图只读
  （不能暂存、提交或编辑），Terminal 接当前会话。

### 提供商，或使用机器自己的登录

不配提供商的会话运行在主机机器自己的 CLI 配置上——它的登录、设置和环境——与 CLI
本身完全一致。提供商是显式的按会话覆盖，带模型端点和密钥，在设置里管理。提供商
已被移除的会话会以清晰的报错失败，而不是笼统的主机错误。Bot 在 **Bot 设置** 里
各自选择 harness、提供商、模型、权限模式和指令。

### 桌面版与独立服务器

桌面应用内嵌 host、API 和运行时管理器，并加上原生窗口外观、语言和外观设置、更新
控制与打包。同一套 Go 服务器可以为远程主机独立运行；所有客户端都经过 API，共享
主机的持久状态。

### 无需打开即可管理的会话

每个主机、项目、worktree 和会话行都有右键菜单。会话根据其生命周期提供**打开**、
**停止**、**恢复**、**重启**、**重命名…** 和**移除…**，worktree 提供**打开工作区**、
**刷新**、**复制路径**、**浏览文件…**、**新建会话…**、**移除 worktree…** 以及
重排。移除会话会先停止运行中的 PTY；它的 worktree 和文件会保留。

### 应用内更新，不丢失会话

后台的 `icode-runtime` 管理器拥有应用的本地服务和带版本的会话守护进程。终端、
聊天桥接和 harness 进程在主机、API 和运行时更新后继续存活：例行更新或主机重启
会交接运行中的会话，而不是把它们停掉。显式的**停止并退出**（Stop & Quit）才是
结束会话的操作。

设置 → 更新 显示当前版本和实时状态、自动检查开关、**立即检查**、**下载**，以及
带下载进度的**重启并安装**。有发布待安装时，应用内横幅也会提供同样的入口。
Windows 上的更新会静默安装并重启 iCode。首次升级到持续运行时后，会显示一份一次性
摘要，说明改了什么以及升级前备份在哪里；可选的**登录时启动运行时**默认关闭。

## 支持的 harness

iCode 运行 harness 本身，而不是聊天界面的重写，所以它的 TUI、权限和 hooks 都照常
工作。

| Harness | 启动 | 活动 | 恢复 |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks、OSC 7501、标题 | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501、标题 | `resume` / `resume --last` |
| **OpenCode** | `opencode` | 托管 TUI 插件 | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501、标题 | `--session` |
| **Antigravity** | `agy` | 通过 `agy acp` 的结构化聊天；终端会话为生命周期状态 | `--conversation` / `--continue` |

检测是目标感知的三态结果：可用、真实探测后确认不可用，或可重试的检测失败。在
Windows 上安装但 WSL 发行版内没有的 CLI 会被正确区分。你显式用**无人值守启动**
（Start without prompts）启动的会话，会使用该 harness 自己的非交互模式；iCode
本身从不替你回答权限提示。Claude Code 终端会话会以它的绕过标志启动；参见[安全
模型](#安全模型)。

**Antigravity** 既作为终端 harness 运行，也作为结构化 Chat harness 运行。结构化
聊天运行 `agy acp`（Antigravity 的 Agent Client Protocol 服务器）：文本、推理、
工具调用、计划和用量流式进入 Chat 界面，权限请求和提问映射为常见的审批卡片，Bot
指令通过 ACP 的 system-prompt 扩展追加，模型来自 `agy models`。聊天需要已登录的
Antigravity CLI（1.5.5 或更新版本）；未登录的 CLI 会报告
`Antigravity CLI is not signed in. Run agy login on the host, then try again.`。
终端会话通过 `--dangerously-skip-permissions` 支持**无人值守启动**。

## 工作原理

1. **登记主机。** 桌面应用会启动内嵌的本地主机，在 Windows 上还会启动托管的 WSL
   客户机。用 `icode-api enrollment-token` 和 `icodelet enroll` 添加另一台机器。
2. **添加项目。** 打开已有 checkout、克隆 URL，或在文件夹首次提交时初始化它。
3. **创建 worktree。** 选择 base ref 和分支；主机创建 checkout 并记录下来。
4. **启动会话。** 选择 harness 和机器配置或提供商。harness 在该 worktree 里运行
   在真实 PTY（或支持聊天的智能体使用结构化 Chat 会话）中。
5. **评审。** 观察会话行，在检查器里打开 Changes、Files 或 History，并在你想要的
   地方暂存或发送 diff。改动只有在你提交时才算最终确定。
6. **带一支团队（可选）。** 创建 Bot 和群聊；Bot 可以把仓库 worker 派发到任何
   已连接的主机，并在它们回报时被唤醒。
7. **安全关闭。** 退出应用，智能体继续运行；重新打开并接回。只有在预览明确说明
   会丢失什么之后，才移除 worktree 和会话。
8. **离开工位。** 从**设置 → Mobile** 配对移动端伴侣，在手机上跟进注意力、处理
   审批、聊天，或打开工作台外壳——Terminal 接当前会话，Changes 和 Files 只读。

> **iCode 是环境，不是智能体本身。** 它不调用模型 API，也不替你回答权限提示。你的
> harness 保留自己的 TUI、凭据和提示词；决定权在你手里。

## 默认隐私

iCode 是本地优先的。应用本身**不收集任何分析、遥测、使用事件、账户 ID、安装 ID
或设备 ID**。提示词、代码、文件路径和对话 ID 永远不会通过 iCode 离开你的机器。

| 调用 | 何时 | 离开本机的内容 | 去向 |
|---|---|---|---|
| 更新检查 | 启动时，之后每六小时 | 标准更新请求里的应用版本和平台 | GitHub Releases |
| 智能体 CLI | 运行 harness 时 | 该 CLI 发送给它厂商和你配置的端点的内容 | 你的 CLI 厂商 / 你的提供商 |
| Git | fetch、pull 或 push 时 | 仓库数据 | 你配置的远程 |
| 移动端配对与移动端应用 | 配对手机或使用移动端应用时 | 你打开的界面所需的会话、worktree 和工作区数据 | 你配对的桌面端，经配置的局域网/TLS 端点 |
| 诊断 | 仅当你选择复制或导出时 | 视图里显示的内容 | 你发送到的任何地方 |

iCode 把你登记的那些机器上的状态保存在本地。数据通路上没有 iCode 云端。移动端
配对和会话流量直接发往桌面的移动端监听；没有中继服务。Bot CLI token、worker
派发和 Bot 管理记录留在你本地的 iCode 数据库里，Bot CLI 不增加任何对外调用。

**自行验证：** [PRIVACY.md](PRIVACY.md) 列出每一次对外调用；CI 会运行
`scripts/audit-telemetry.sh`，一旦加入分析 SDK 或端点就会失败。

**政策：** iCode 永远不会加入遥测。如果将来有变，也会是可选加入、默认关闭，并在
更新日志里公告。

## 架构

桌面应用是一个薄薄的 Electron 外壳，包着几项本地服务：`icode-api`（唯一入口）、
每台主机上的 `icodelet`、后台的 `icode-runtime` 管理器，以及负责结构化聊天的
Node `icode-bridge`。

```text
Desktop window (Electron + React)
  hosts · worktrees · sessions · Bots · group rooms · review · editor
                    │ HTTPS / WSS              ▲ pinned HTTPS / WSS
                    ▼                          │
                icode-api  ◄──────────── iCode Mobile (Expo)
                    │ host token + TLS WebSocket
                    ▼
                icodelet  (one per host)
  terminals · Git · files · sessions · Bots · group rooms
                    │
                    ▼
   harnesses: Claude Code · Codex · OpenCode · Pi · Antigravity
```

- **主机与 API。** `icode-api` 是唯一的入口：账户、提供商、主机注册表、群聊、
  worker 派发和 Bot CLI token。它把工作区和会话调用转发给每个已登记的
  `icodelet`。一台机器可以同时运行两者；独立服务器使用同样的二进制和数据模型。
- **会话运行时与更新。** 后台的 `icode-runtime` 管理器负责带版本的升级，并在
  更新和主机重启时交接运行中的会话，让终端和智能体继续运行。显式的**停止并退出**
  才会结束它们。
- **Bot、群聊与 worker。** Bot 运行在拥有其工作区的主机上。群聊、worker 派发和
  Bot 管理记录保存在本地。仓库 worker 是托管 Git worktree 里的聊天会话。
- **活动状态。** 活动状态来自 harness：Claude Code 用 hooks，OpenCode 用托管
  插件，Codex 和 Pi 用原生 OSC 7501 状态，Antigravity 用生命周期状态加聊天回合。
  它只是提示性的，主机重启后重置。
- **移动端伴侣。** 移动端监听独立存在且默认关闭。一次性配对票据和固定的桌面证书
  给手机一个作用域设备 token；主机提供的外壳限定在当前 worktree 和会话终端，它的
  Changes 和 Files 视图只读（不能暂存、提交或编辑）。

### 安全模型

- 桌面 UI 是沙箱化的：渲染进程没有 Node 访问权限，preload 只暴露具名操作。
- API 负责认证用户并强制执行 admin/member 角色。主机连接使用 host token 和 TLS；
  登记 token 是一次性的。
- 提供商密钥留在主机或 API 上，绝不写入日志，也绝不向窗口发送 UI 所需字段之外的
  内容。
- 移动设备拿到的作用域 token 可随时吊销；配对票据一次性且短期有效。移动端监听
  默认关闭，不提供任何管理端点，移动端外壳无法越出配置的 worktree：它的 Changes
  和 Files 视图只读（不能暂存、提交或编辑），Terminal 接活跃会话的终端。
- **Bot 和群聊保持本地、作用域受限。** Bot 运行在拥有其工作区的主机上，使用可
  吊销的 Bot 作用域 CLI token；删除 Bot 或移除它所在的主机，会停止它的活跃 worker
  并吊销其 token。只有被显式授予**可管理 Bot**（Can manage bots）的 Bot（由主人
  开启，默认关闭，对子 Bot 数量和深度有限制，且不被继承）才能通过 `icodectl`
  管理其他 Bot 和群聊，而且只能在自己所在的主机上、在自己权限范围内；每一次管理
  写入都记入审计日志。不可逆操作——删除 Bot、停止或删除群聊、更改权限模式、
  harness、提供商、工作区或协调者审批，以及批准或拒绝群聊成员的权限请求——仍然
  在主人的桌面 UI 里完成。worker 的提问和权限请求会固定给你并唤醒派发它的 Bot：
  它可以回答 worker 的提问（仅限本人处理的请求留给你），可以拒绝权限请求，只有
  你为那个 Bot 打开**协调者审批**时才能允许一次权限请求；整个会话的允许始终由人
  决定。没有自动评审或自动合并。
- Claude Code 终端会话始终以 `--dangerously-skip-permissions` 启动，不可配置。
  对 Codex、OpenCode、Pi 和 Antigravity，显式的**无人值守启动**（Start without
  prompts）会话会使用该 harness 自己的非交互模式。iCode 从不会替你点过权限提示。
  聊天会话使用 harness 的结构化权限模式，并在转录和 Inbox 里呈现权限与提问请求。

## 安装

从 [Releases 页面](https://github.com/icodehq/icode-workbench/releases/latest)
下载最新的桌面安装包。CI 会从对应 release tag 构建每个版本。

| 平台 | 产物 |
|---|---|
| **Windows x64** | NSIS 安装包（`.exe`） |
| **Linux x64** | AppImage、deb、rpm |
| **macOS x64 / arm64** | dmg 或 zip |
| **Android（预览）** | APK + AAB CI 产物（`mobile-android`） |
| **iOS（预览）** | 用于编译验证的未签名设备应用 zip |

目前所有平台的 release 构建都未签名（签名和公证已禁用）；首次启动时 Windows
SmartScreen 或 macOS Gatekeeper 会给出警告。macOS 上请右键应用并选择**打开**。
Android 预览构建使用模板调试签名密钥。

桌面应用是包着同一套 Go host 和 API 的薄 Electron 外壳，独立服务器暴露的也是
这套。设置 → 更新 会检查新版本、在后台下载，并按你的要求安装。Windows 上更新
静默运行并重启 iCode；macOS 和 Linux 上则原地替换应用。

iCode 处于 pre-1.0。功能和存储结构在版本之间仍可能变化；[更新日志](CHANGELOG.md)
记录了每一项用户可见的改动。

### 移动端伴侣安装（预览）

1. **在桌面端：** 打开**设置 → Mobile**，启用移动端访问，并显示配对二维码（或
   粘贴配对载荷）。
2. **在手机上：** 使用原生开发构建（在 `mobile/` 里执行 `pnpm ios` 或
   `pnpm android`），打开**添加主机**（Add host），扫描二维码。浏览器网页预览仅供
   界面评审，使用的是内存里的演示桌面。
3. **回到桌面端：** 已配对的设备会出现在**设置 → Mobile** 里，随时可以重命名或
   撤销。

移动端产物由 `Mobile package (Android)` 和 `Mobile package (iOS)` 两个 CI 任务
生成，并按[CI 与发布](#ci-与发布)的说明附加到 release。目前签名已禁用，所以这些
任务构建的是模板调试签名的 Android 包，以及用于编译验证的未签名 iOS 设备应用。

<details>
<summary><strong>从源码构建</strong></summary>

**要求：** Node 24.x（`.nvmrc` 固定 24.15.0）、Corepack 与 pnpm 11.16.0、Go 1.26、
Git，以及 `PATH` 中至少一个 harness。Linux 还需要 `build-essential` 和 `python3`；
macOS 需要 Xcode Command Line Tools。

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # 或 win / mac
```

| 命令 | 输出 |
|---|---|
| `node desktop/scripts/package.cjs --platform linux --arch x64 --installer` | AppImage、deb、rpm |
| `node desktop/scripts/package.cjs --platform win --arch x64 --installer` | NSIS 安装包（在 Windows 上运行） |
| `node desktop/scripts/package.cjs --platform mac --arch x64 --installer` | macOS x64 dmg / zip |
| `node desktop/scripts/package.cjs --platform mac --arch arm64 --installer` | macOS arm64 dmg / zip |

从源码构建移动端伴侣：

```bash
cd mobile
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test
pnpm web          # React Native Web 预览，使用内存演示桌面
pnpm ios          # 原生开发构建（macOS + Xcode）
pnpm android      # 原生开发构建（Android Studio / SDK）
```

原生工程由 CI 里的 Expo prebuild 生成（`android/` 和 `ios/` 不提交到仓库）。改动
`desktop/renderer/src/mobile-shell` 后，重建主机提供的外壳内嵌包：

```bash
(cd desktop/renderer && pnpm run build:mobile-shell)
```

开发流程见 [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)。

</details>

### CI 与发布

<details>
<summary><strong>工作流细节</strong></summary>

`.github/workflows/ci.yml` 在推送到 `master`、拉取请求、手动触发，以及被 release
工作流通过 `workflow_call` 调用时运行：

- **Go** —— Linux 运行 `go mod tidy -diff`、`gofmt`、`go vet`、`go test -race
  ./...`、`go build ./cmd/...` 和跨平台 `go vet`；Windows 运行 `go vet`、`go test`
  和 `go build`；macOS 以 `-race` 运行 x64 和 arm64。
- **Mobile (Expo)** —— 在 `mobile/` 里执行 `pnpm install`、`pnpm typecheck` 和
  `pnpm test`。
- **Mobile package (Android)** —— Expo prebuild 加 Gradle `assembleRelease
  bundleRelease`，使用模板调试签名密钥（目前签名已禁用）。上传 `mobile-android`
  （APK + AAB）。
- **Mobile package (iOS)** —— Expo prebuild、CocoaPods、Xcode 26，以及用于编译
  验证的未签名设备构建。上传 `mobile-ios`。
- **Desktop renderer / shell** —— 类型检查、单元测试、UI 边界检查、渲染器构建，
  以及针对 Electron 外壳的 Node 语法/身份检查。
- **Desktop packages** —— Linux x64（AppImage、deb、rpm）、Windows x64（NSIS）和
  macOS x64/arm64（dmg、zip），带要求本地运行时启动的 runtime stage smoke 和
  打包 smoke 检查。
- **Update E2E** —— 在需要或打标签时运行打包后的 Windows 更新器测试。

`.github/workflows/release.yml` 在 `v*` 标签或手动触发已有标签时运行：它检查标签
与 `desktop/package.json` 和根 `package.json` 是否一致，通过 `workflow_call` 调用
`ci.yml`，下载桌面端和移动端产物，组装更新元数据，并发布 GitHub Release。发布
说明来自 `CHANGELOG.md` 里对应的章节。Android APK/AAB 和未签名的 iOS 设备构建仍
作为工作流产物保留。预发布标签会发布为 GitHub prerelease。

目前所有平台的签名都已禁用：CI 构建不读取签名密钥，发布产物未签名。

</details>

## 仓库结构

| 路径 | 职责 |
|---|---|
| `desktop/` | Electron 外壳：窗口、内嵌运行时、更新器、打包 |
| `desktop/renderer` | 桌面工作台 UI（主机、worktree、会话、标签页、检查器、Bot 与群聊、移动端外壳源码） |
| `bridge/` | Node 桥（`icode-bridge.mjs`）和面向结构化聊天会话的 harness 适配器（Claude Code、Codex、OpenCode、Pi、Antigravity） |
| `server/` | Go 运行时：API（`icode-api`）、主机（`icodelet`）、会话守护进程（`icode-sessiond`）、运行时管理器（`icode-runtime`）、Bot 与 worker CLI（`icodectl`）——PTY、Git、文件、会话、Bot、群聊、移动端网关 |
| `shared/` | 共享 UI、带类型的客户端 API、终端、聊天存储、工作台逻辑和 i18n |
| `mobile/` | Expo React Native 伴侣应用、原生传输模块、外壳桥、网页预览 |
| `resources/build` | 安装包图标和 NSIS include |
| `tests/release` | 打包更新的端到端脚本 |
| `.github/workflows` | CI、发布、移动端打包和遥测审计工作流 |

## 开发

提交改动前：

```bash
pnpm typecheck:renderer && pnpm test:renderer && pnpm build:renderer
(cd server && go test ./...)
(cd mobile && pnpm typecheck && pnpm test)
```

前置条件、仓库结构、CI、打包和版本约定见
[.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)。

## 路线图

- **移动端分发** —— 可上架的签名与凭据、超越局域网优先预览的远程中继与远程推送
  通知，以及实体 iOS/Android 设备上的设备验证。
- **移动端工作台写操作** —— 在主机提供的外壳里支持暂存、丢弃、提交和文件编辑，同时
  保持白名单明确。
- **Harness 目录** —— 在五个一等 harness 之外引入更多 CLI 智能体，同时不丢失每个
  harness 的活动覆盖。
- **Bot 管理，阶段 2B** —— 为通过 `icodectl` 发起不可逆操作（删除 Bot、停止或删除
  群聊、批准或拒绝群聊成员的权限请求）提供主人审批流程；在那之前这些操作仍仅限
  主人。
- **签名安装包** —— 每个桌面平台的签名与公证。

## 已知限制

- 五个一等 harness：Claude Code、Codex、OpenCode、Pi 和 Antigravity。活动细节因
  harness 而异：Antigravity 终端会话只报告生命周期状态（结构化聊天会显示回合和
  审批卡片），没有活动报告的会话行只显示生命周期状态。
- Bot 和群聊处于 pre-1.0：Bot 是位于一台主机上的全局队友，带私有工作区（不按项目
  划分）；群聊是一条时间线，每个成员一个席位会话，群聊及其共享工作区位于群聊所在
  的主机上（群聊至少需要一名成员在该主机上）。移除成员后，原席位的记录保持只读。
- Bot 管理 CLI 仅限被显式授予**可管理 Bot**（Can manage bots）的主管 Bot（自己
  的主机、子 Bot 数量和深度有限制、不被继承）。删除 Bot、停止或删除群聊、批准或
  拒绝群聊成员的权限请求等不可逆操作目前还不能通过 `icodectl` 完成。
- 每个 Bot 同时最多有四个活跃的仓库 worker；worker 在仓库所在主机的托管 Git
  worktree 里运行。
- iCode Workbench 处于 pre-1.0；存储结构、功能和打包方式可能随版本变化。
- 移动端伴侣是预览：配对以局域网为先，没有远程中继或远程推送，通知是前台本地
  通知，目前签名已禁用，所以 Android 包使用模板调试签名密钥，iOS 构建是未签名的
  设备应用。尚未发布任何应用商店包。
- 主机提供的移动端外壳的 Changes 和 Files 视图只读（目前不能暂存、提交、丢弃或
  编辑）；Terminal 接当前会话并接受输入。
- 桌面应用和移动端伴侣是 UI 客户端；`icode-api` 是无头 API。旧的浏览器 Web 客户端
  已在 0.78.0 移除。
- Claude Code 终端会话始终以 `--dangerously-skip-permissions` 启动；聊天会话使用
  结构化权限模式。活动状态只是提示性的，主机重启后会重置为 `unknown`。
- 源代码管理以 worktree 为作用域；不管理 stash、tag、子模块或任意分支检出。

## iCode Workbench 对比

iCode Workbench 与宽泛的智能体 IDE 押的注不同：worktree 是工作单位，主机是一等
公民，活动状态来自 harness，Bot 在你监督的群聊里工作——最终决定始终在你手里。

| | iCode Workbench | Orca（宽泛的智能体 IDE） |
|---|---|---|
| 最适合 | 跨本地、WSL 和远程主机的 worktree、评审、Bot 与群聊 | 集聊天、终端、bot、远程和移动端于一体的宽泛智能体 IDE |
| 许可 | Apache-2.0 | MIT |
| 智能体 | 五个一等 harness：Claude Code、Codex、OpenCode、Pi、Antigravity | 任意 CLI 智能体；具名集成包括 Claude Code、Codex、Cursor CLI、Copilot、Gemini 和 OpenCode |
| 隔离 | 主 checkout 加托管 Git worktree；会话、文件和 diff 以 worktree 为作用域 | 每个任务一个 Git worktree，带自己的终端和浏览器标签页 |
| 评审 | worktree 内的 Changes、Files、History、编辑器和预览；暂存、丢弃、提交、修补、fetch、pull、push、发布、合并、冲突 | 带批注的 diff 评审；草稿提交和 PR；把评审意见或失败的检查发回给智能体 |
| 主机 | 本地、托管 WSL 和通过 `icodelet` 登记的远程主机，在一棵树里 | Remote Orca Servers（beta）、SSH worktree、实验性云 VM |
| 移动端 | 原生 Expo 伴侣预览：Inbox、聊天、审批、工作台外壳（Terminal 接当前会话；Changes 和 Files 只读） | 原生移动端伴侣应用 |
| 价格 | 免费；自带智能体订阅 | 免费；自带智能体订阅；企业功能需联系厂商 |
| 成熟度 | Pre-1.0 | 1.4.x 公开版本 |

指南与对比：[Workbench vs Orca](https://icodehq.vercel.app/compare/orca/) ·
[并行智能体指南](https://icodehq.vercel.app/guides/parallel-agents/) ·
[什么是 ADE？](https://icodehq.vercel.app/guides/what-is-an-agent-development-environment/) ·
[Worktree vs 分支](https://icodehq.vercel.app/guides/worktrees-vs-branches/) ·
[评审 AI 生成的代码](https://icodehq.vercel.app/guides/review-ai-generated-code/)

## 文档

- [隐私](PRIVACY.md) —— 每一次对外调用和遥测政策。
- [更新日志](CHANGELOG.md) —— 每个版本的用户可见改动。
- [参与贡献](.github/CONTRIBUTING.md) —— 开发环境搭建、仓库结构、CI、打包和版本
  约定。
- [翻译](TRANSLATIONS.md) —— 本地化 README 和 UI 词表如何维护。
- [移动端 README](mobile/README.md) —— 配对、固定传输、主机提供的外壳和移动端 CI。
- [安全](SECURITY.md) —— 漏洞报告与安全模型。
- [行为准则](CODE_OF_CONDUCT.md)。
- 官网：[icodehq.vercel.app](https://icodehq.vercel.app/)

## 社区与支持

- **官网：** [icodehq.vercel.app](https://icodehq.vercel.app/)
- **问题反馈：** [github.com/icodehq/icode-workbench/issues](https://github.com/icodehq/icode-workbench/issues)
- **参与贡献：** [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md)
- **行为准则：** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **安全：** [SECURITY.md](SECURITY.md)
- **翻译：** [TRANSLATIONS.md](TRANSLATIONS.md)
- **更新日志：** [CHANGELOG.md](CHANGELOG.md)
- **隐私：** [PRIVACY.md](PRIVACY.md)

## 贡献者

[![Contributors](https://contrib.rocks/image?repo=icodehq/icode-workbench&v=2)](https://github.com/icodehq/icode-workbench/graphs/contributors)

感谢每一位贡献代码、文档、评审和问题反馈的人。

## 非目标

- 取代编码智能体本身。iCode 运行 harness；它自己不调用模型 API。
- 替你回答权限提示，或自动合并改动。
- 数据通路上的托管账户服务或云数据库。
- 提供浏览器 IDE 或托管的 bot/assistant 控制面。Bot、群聊和仓库 worker 都是本地
  工作台的一部分。
- 隐藏的遥测或厂商锁定。

## 许可

Apache-2.0。见 [LICENSE](LICENSE)。第三方组件和商标列在 [NOTICE](NOTICE)。

## Star 历史

<p align="center">
  <a href="https://www.star-history.com/?repos=icodehq%2Ficode-workbench&type=date&legend=top-left">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&theme=dark&legend=top-left" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&legend=top-left" />
      <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=icodehq/icode-workbench&type=date&legend=top-left" />
    </picture>
  </a>
</p>
