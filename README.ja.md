# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <strong>日本語</strong> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<h3 align="center">エージェントの艦隊を動かす。判断はあなたに。</h3>

<p align="center">
  iCode Workbench は Claude Code、Codex、OpenCode、Pi のためのオープンソースの
  エージェント開発環境です。ローカル、WSL、リモートの各ホストをひとつのワークベンチに
  まとめ、本物のターミナルと Git ワークツリーを使い、エージェントが作業した場所で
  レビューできます。ターミナルは独立した host が保持するため、ウィンドウを閉じても
  アプリを終了してもエージェントは停止しません。
</p>

<p align="center">
  <strong>テレメトリーなし。クラウドアカウントなし。解析なし。</strong><br/>
  iCode にはホスト型サービス、インストール ID、解析エンドポイントがありません。
  アプリ内からモデル API を呼び出すこともありません。
  <a href="PRIVACY.md">すべての外部リクエストを確認 →</a>
</p>

## iCode Workbench を選ぶ理由

- **すべてのホストをひとつのワークベンチに。** ローカルホスト、管理された WSL
  ゲスト、`icodelet` で登録したリモートマシンが同じサイドバーを共有します。
  エージェントはコードがある場所で実行されます。
- **ワークツリーが作業単位。** 各リポジトリにはプライマリ checkout と任意数の
  管理された Git ワークツリーがあり、セッション、ファイル、diff、履歴は開いている
  ワークツリーに紐づきます。並行作業が同じ checkout を編集することはありません。
- **本物のターミナルであり、チャット UI の再実装ではありません。** 各セッションは
  harness 自身の TUI を本物の PTY 上で実行し、スクロールバック、色、リンク、
  権限プロンプトをそのまま保ちます。host がプロセスを独立して保持するため、
  ウィンドウを閉じてもセッションは動き続けます。
- **エージェントが作業した場所でレビュー。** インスペクターには Changes、Files、
  History が常駐し、diff はターミナル横の中央タブで開きます。ステージ、
  アンステージ、破棄、コミット、amend、pull、push、publish、マージコンフリクトの
  解決までワークベンチ内で完結します。
- **ファイルとプレビュー。** Files パネルはインライン絞り込み、名前・種類・更新日時
  での並べ替え、フォルダースコープ、無視ファイルとドットファイルの切替、ライブ
  watch、OS からのドラッグ＆ドロップによるチャンクアップロード（キャンセル・再試行・
  元に戻す対応）、フォルダーから通常のターミナルタブを開く操作に対応します。HTML、
  Markdown、CSV/TSV、Office、PDF、画像、音声・動画をワークベンチ内でプレビューでき、
  HTML には Design Mode の注釈機能もあります。

- **画面スクレイピングに頼らない状態把握。** Claude Code の hooks、OpenCode の
  管理 TUI プラグイン、Codex と Pi のネイティブ OSC 7501 が活動状態を提供します。
  作業中、対応が必要、権限が必要、完了、停止、失敗をセッション行の状態色ドットと
  1 行のステータスで示し、Attention リストが対応の必要なセッションをまとめます。
- **ローカルファースト、セルフホスト。** 状態は各ホストの SQLite に保存されます。
  ホスト型サービスもテレメトリーもなく、iCode はモデル API を呼び出しません。
  harness は自分の認証情報を保持し、あなたが設定したエンドポイントに接続します。
- **デスクトップとブラウザーで同じデータ。** デスクトップアプリは host と API を
  内蔵します。同じ Web クライアントを `icode-api` から配信でき、ブラウザーログイン、
  モバイル向けレイアウト、管理者/メンバーロールをサポートします。

## 対応する harness

| Harness | 活動ソース | 再開 |
|---|---|---|
| **Claude Code** | 管理 hooks、OSC 7501、ターミナルタイトル | `--resume` / `--continue` |
| **Codex** | OSC 7501、ターミナルタイトル | `resume` / `resume --last` |
| **OpenCode** | 管理 TUI プラグイン | `--session` / `--continue` |
| **Pi** | OSC 7501、ターミナルタイトル | `--session` |

検出は対象を意識した三状態です。利用可能、実際のプローブ後に利用不可、または
再試行可能な検出失敗です。Windows にインストールされていても WSL ディストリビューション
内にない CLI は正しく区別されます。明示的に **Start without prompts** を選んだ
セッションはその harness 自身の非対話モードを使用し、iCode 自体が権限プロンプトに
答えることはありません。

## インストール

[Releases ページ](https://github.com/icodehq/icode-workbench/releases/latest)
から最新のインストーラーをダウンロードしてください:

| プラットフォーム | 成果物 |
|---|---|
| **Windows x64** | NSIS インストーラー（`.exe`） |
| **Linux x64** | AppImage、deb、rpm |
| **macOS x64 / arm64** | dmg または zip |

設定 → 更新 から新バージョンの確認、ダウンロード、インストールができます。
Windows では更新がサイレントにインストールされ、自動的に再起動します。
iCode は pre-1.0 であり、機能やストレージ構造はリリースごとに変わる可能性があります。

## ソースからビルド

**必要なもの:** Node 24.x（`.nvmrc` は 24.15.0 を固定）、Corepack と pnpm 11.16.0、
Go 1.26、Git、および `PATH` 上の少なくとも 1 つの harness。Linux では
`build-essential` と `python3`、macOS では Xcode Command Line Tools も必要です。

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # または win / mac
```

## ステータス

iCode Workbench は活発に開発中で、反復が速いプロジェクトです。機能、ストレージ
構造、パッケージングはリリースごとに変わる可能性があります。実際の作業では通常の
Git の運用を心がけ、アップグレード前に [変更履歴](CHANGELOG.md) を確認してください。

> これは翻訳による概要です。英語版 README が正式な情報源であり、詳細は
> [English README](README.md) を参照してください。

[English README](README.md) · [コントリビューション](.github/CONTRIBUTING.md) ·
[セキュリティポリシー](SECURITY.md) · [翻訳](TRANSLATIONS.md) · [変更履歴](CHANGELOG.md)
