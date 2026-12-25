# iCode Workbench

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

<p align="center">
  <a href="#下载"><strong>下载</strong></a> &nbsp;·&nbsp;
  <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
  <a href="#语音优先入口icode-dive">iCode Dive</a> &nbsp;·&nbsp;
  <a href="https://icodehq.vercel.app/guides/">使用指南</a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新日志</a>
</p>

<h3 align="center">运行智能体舰队。保留判断。</h3>

<p align="center">
  iCode Workbench 是面向 Claude Code、Codex、OpenCode 和 Pi 的开源智能体开发环境。
  本地、WSL 和远程主机统一在一个工作台中；使用真实终端和 Git 工作树，并在智能体
  工作的地方完成评审。终端由独立 host 持有，关闭窗口或退出应用都不会停止智能体。
</p>

<p align="center">
  <strong>无遥测。无云端账号。无分析。</strong><br/>
  iCode 没有托管服务、安装 ID 或分析端点；应用内也不会调用模型 API。
  <a href="PRIVACY.md">查看所有对外请求 →</a>
</p>

## 下载

从 [GitHub Releases](https://github.com/icodehq/icode-workbench/releases/latest)
或 [官网下载页](https://icodehq.vercel.app/workbench/#install) 获取最新桌面安装包。
CI 会从对应 release tag 构建每个版本。

| 平台 | 安装包 |
|---|---|
| **Windows x64** | NSIS 安装包（`.exe`） |
| **Linux x64（WSL2/WSLg）** | AppImage、deb、rpm |
| **macOS x64 / arm64** | dmg 或 zip |

配置了 CI 签名凭据时 release 会签名；未签名构建仍会生成安装包，Windows
SmartScreen 或 macOS Gatekeeper 会在首次启动时提示。macOS 上请右键应用并选择
**打开**。Android / iOS 预览构建见[移动端安装](#移动端伴随应用预览)。

## 快速开始

1. **安装 iCode Workbench**：按上面的下载区选择 Windows、Linux 或 macOS 桌面安装包；
   可选配对移动端预览应用，在外出时处理审批。
2. **确保 `PATH` 中有受支持的 harness**：Claude Code、Codex、OpenCode 或 Pi。
   Workbench 负责启动 harness 本身，不提供模型 API key，也不替代 harness 自己的凭据。
3. **在 Workbench 中打开仓库**，创建或选择一个 Git worktree。
4. **在该 worktree 中启动会话或任务**，选择要运行的 harness；隔离会话会运行在
   自己的分支和 worktree 中。
5. **在真实终端里工作，并在原地审查**：检查 Changes、Files 和 History，接受、拒绝
   或要求修改，不需要离开工作台。移动端预览可用于处理审批。

第一次用多 agent 工作流？可以看 [官网 Guides](https://icodehq.vercel.app/guides/)。

## 语音优先入口：iCode Dive

[iCode Dive](https://github.com/icodehq/icode-dive) 是语音优先的 computer-use
harness 与 coding agents 的 Orb。对屏幕说话，让 Dive 捕获视觉上下文并生成
grounded prompt，语音确认后把任务交给你的 coding agent。Workbench 是控制室：
运行并管理 Agent 舰队，最终判断始终在你手里。

- **看和说：** 活动窗口捕获、策略检查、审批、Confirm Pill 与语音输入/输出。
- **带上下文交接：** Orb 把模糊语音变成带捕获视觉上下文的 grounded prompt，交给
  Claude Code、Codex、OpenCode、Pi 等 coding agent。
- **独立产品，同一套理念：** 两者都是 Apache-2.0、local-first、无遥测；各自都可以
  独立使用，合起来覆盖从语音捕获到舰队审查的完整流程。

[下载 Dive](https://github.com/icodehq/icode-dive/releases/latest) ·
[快速开始](https://github.com/icodehq/icode-dive/blob/master/README.zh-CN.md#快速开始) ·
[GitHub](https://github.com/icodehq/icode-dive)

## 为什么选择 iCode Workbench？

- **所有主机，一个工作台。** 本地主机、托管 WSL 客户机和通过 `icodelet` 注册的
  远程机器共享同一个侧边栏。智能体在代码所在的地方运行。
- **以工作树为单位。** 每个仓库有一个主 checkout 和任意数量的托管 Git 工作树；
  会话、文件、diff 和历史都绑定到当前工作树，并行工作不会改到同一个 checkout。
- **真实终端，不是聊天界面重写。** 每个会话都是 harness 自己的 TUI，运行在真实
  PTY 中，保留滚动回放、颜色、链接和权限提示。host 独立持有进程，窗口关闭后
  会话继续运行。
- **在智能体工作的地方评审。** 检查器常驻 Changes、Files、History；diff 在终端旁
  的中央标签页打开，可在工作台内暂存、取消暂存、丢弃、提交、修补、拉取、推送、
  发布和处理合并冲突。
- **不靠屏幕抓取的状态。** Claude Code hooks、OpenCode 的托管 TUI 插件，以及
  Codex/Pi 原生的 OSC 7501 共同提供活动状态：工作中、需要你、需要权限、已完成、
  已停止或失败。会话行显示状态色点和单行状态，Attention 列表汇总需要处理的会话。
- **文件与预览。** Files 面板支持内联过滤、按名称/类型/修改时间排序、文件夹范围、
  忽略和点文件开关、实时 watch、从系统拖放分块上传（可取消、重试和撤销），以及从
  文件夹菜单打开普通终端标签。HTML、Markdown、CSV/TSV、Office、PDF、图片和音视频
  可在工作台内预览，HTML 还提供 Design Mode 标注。

- **本地优先，自托管。** 状态保存在各主机的 SQLite 中；没有托管服务、没有遥测，
  iCode 也不调用模型 API。harness 保留自己的凭据，并连接你配置的端点。
- **桌面与远程主机，同一份数据。** 桌面应用内嵌 host 与 API；同一套 Go 服务器
  也可以独立运行，供远程主机使用。

## 支持的 harness

| Harness | 活动来源 | 恢复 |
|---|---|---|
| **Claude Code** | 托管 hooks、OSC 7501、终端标题 | `--resume` / `--continue` |
| **Codex** | OSC 7501、终端标题 | `resume` / `resume --last` |
| **OpenCode** | 托管 TUI 插件 | `--session` / `--continue` |
| **Pi** | OSC 7501、终端标题 | `--session` |

检测是目标感知的三态结果：可用、探测后确认不可用，或可重试的检测失败。在 Windows
上安装但 WSL 发行版内没有的 CLI 会被正确区分。显式选择 **Start without prompts**
的会话会使用该 harness 自己的非交互模式；iCode 本身不会替你回答权限提示。

## 安装

从 [Releases 页面](https://github.com/icodehq/icode-workbench/releases/latest)
下载最新安装包：

| 平台 | 产物 |
|---|---|
| **Windows x64** | NSIS 安装包（`.exe`） |
| **Linux x64** | AppImage、deb、rpm |
| **macOS x64 / arm64** | dmg 或 zip |

设置 → 更新 中可以检查、下载并安装新版本；Windows 上更新会静默安装并自动重启。
iCode 仍处于 pre-1.0，功能和存储结构可能随版本变化。

## 从源码构建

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

## 状态

iCode Workbench 处于活跃开发阶段，迭代很快。功能、存储结构和打包方式可能随版本
变化。请在真实项目中使用正常的 Git 工作习惯，并在升级前查看
[更新日志](CHANGELOG.md)。

> 这是翻译概览。英文版 README 是权威来源；完整细节以
> [English README](README.md) 为准。

[English README](README.md) · [参与贡献](.github/CONTRIBUTING.md) ·
[安全政策](SECURITY.md) · [翻译](TRANSLATIONS.md) · [更新日志](CHANGELOG.md)
