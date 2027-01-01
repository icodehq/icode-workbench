# iCode Workbench

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <strong>한국어</strong> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.pt-BR.md">Português (BR)</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a>
</p>

<h2 align="center">에이전트 워크벤치 안의 Bots.</h2>

<p align="center">
  오픈 소스. 평소 쓰는 Claude Code, Codex, OpenCode, Pi, Antigravity를 그대로 이
  컴퓨터, WSL, 또는 등록된 어떤 호스트에서든 실행합니다. 역할, 지침, 전용
  워크스페이스를 가진 Bots를 추가하고, 여러 Bot을 한 그룹 룸에 넣어 하나의
  타임라인과 워크스페이스를 공유하게 하며, 서로 작업을 넘겨주고 결과를 보고하는
  리포지토리 워커를 보내세요. 그런 다음 모든 diff를 리뷰하고 최종 결정은 직접
  내리면 됩니다.
</p>

> 이 문서는 AI가 번역한 개요입니다. 전체 내용과 정확한 정보는
> [English README](README.md)를 참고하세요(영어판이 기준입니다).

## Bots와 그룹 룸

- **Bots** — 역할, 지침, 전용 워크스페이스, 전용 채팅을 가진 상주 팀원입니다.
  **New bot**(**Bots** 사이드바의 **+** 버튼)으로 만들고 **Bot settings**에서
  하네스, 프로바이더, 모델, 권한 모드, 지침을 고릅니다.
- **Bot 채팅** — 워크트리 채팅과 같은 트랜스크립트, 컴포저, 첨부, `@` 멘션, 큐
  제어를 공유하며, Bot 고유의 헤더, **Activity** / **Files** 패널, 워커 카드가
  더해집니다.
- **그룹 룸** — 여러 Bot이 하나의 타임라인과 하나의 워크스페이스를 공유하는
  대화입니다. 답하는 사람은 **Coordinator**(아무도 멘션하지 않은 글의 기본
  응답자), **All bots**, **Only when mentioned** 중에서 고릅니다. `@` 멘션으로
  작업을 넘길 수 있고, 답글 수나 인계 깊이에 제한이 없습니다. 권한과 질문
  요청은 멤버 전환기가 있는 승인 패널에 모입니다.
- **공유 워크스페이스와 파일** — 각 룸은 룸이 있는 호스트에 공유 워크스페이스
  폴더를 가집니다. 오른쪽 사이드바에는 **Items**, **Members**, **Files** 탭이
  있습니다. Files는 공유 워크스페이스와 각 멤버의 워크스페이스를 나란히 보여
  주며 이미지, 오디오, 비디오를 인라인으로 미리 볼 수 있습니다.
- **리포지토리 워커** — Bot은 직접 파일을 편집하는 대신 관리되는 Git 워크트리
  안의 일반 채팅 세션인 워커에게 코딩 작업을 맡길 수 있습니다. Bot 하나당 최대
  4개의 활성 워커를 둘 수 있습니다. 새 워크트리에서 시작한 워커는 완료, 실패,
  중지 상태로 24시간이 지나고 호스트가 브랜치 병합, 깨끗한 체크아웃, 활성 세션
  없음을 확인한 경우에만 자동 정리됩니다. 워커의 질문과 권한 요청은 나에게
  고정되고 요청을 보낸 Bot을 깨웁니다. Bot은 질문에 답하고 권한 요청을 거부할 수
  있으며, 한 번 허용은 해당 Bot의 **Coordinator approvals**를 켰을 때만
  가능합니다. 세션 전체 허용은 언제나 사람이 결정합니다.
- **`icodectl`로 Bot 관리** — 모든 Bot 채팅은 `ICODE_CLI_COMMAND` 환경 변수로
  `icodectl` 명령줄을 사용할 수 있습니다. **Can manage bots**를 명시적으로 받은
  슈퍼바이저 Bot만 자기 호스트와 권한 범위 안에서 다른 Bot과 룸을 관리할 수
  있습니다(기본 꺼짐, 하위 Bot 수와 깊이 제한, 상속되지 않음, 모든 관리 쓰기는
  감사 로그에 기록). Bot 삭제, 룸 중지·삭제, 룸 멤버의 권한 요청 승인·거부 같은
  되돌릴 수 없는 작업은 소유자의 데스크톱 UI에 남아 있습니다.

## 주요 기능

- **워크트리와 세션.** 저장소를 열고 전용 브랜치에 워크트리를 만든 뒤, 그 안에서
  실제 하네스 세션을 필요한 만큼 병렬로 실행합니다. 세션은 코드가 있는 곳(로컬,
  WSL, 원격 호스트)의 실제 PTY 또는 구조화 채팅에서 실행됩니다.
- **제자리 리뷰.** 터미널 옆에서 diff를 보고, 노트를 정확한 줄에 고정하고, 하나의
  Request changes 프롬프트를 같은 워크트리의 실행 중 세션에 보냅니다. 스테이지,
  커밋, amend, pull, push, 충돌 해결까지 워크벤치 안에서 끝납니다.
- **진짜 편집기와 미리보기.** Monaco가 파일을 제자리에서 편집하고, Markdown,
  HTML Design Mode, CSV, Office, PDF, 이미지, 오디오, 비디오를 다른 앱 없이 미리
  봅니다.
- **모든 호스트를 한 트리로.** 이 컴퓨터, 관리되는 WSL 게스트, `icodelet`으로
  등록한 원격 머신이 같은 사이드바를 공유합니다.
- **모바일 컴패니언(미리보기).** 휴대폰을 페어링해 호스트 전반의 주의 상태를
  따라가고, 권한과 질문 요청에 인라인으로 답하고, 네이티브로 채팅하고, 호스트가
  제공하는 Terminal·Changes·Files 뷰(Changes와 Files는 읽기 전용, Terminal은 활성
  세션에 연결)를 엽니다.
- **행동할 수 있는 주의 상태.** 세션 행은 하네스 hooks, OSC 7501, 관리 플러그인이
  보고한 상태(작업 중, 확인 필요, 권한 필요, 완료, 중지, 실패)를 보여 주며 화면
  스크래핑은 쓰지 않습니다. Attention 목록이 프로젝트를 넘나들며 처리할 것을
  모읍니다.
- **세션을 끊지 않는 업데이트.** 분리된 런타임 관리자와 버전 관리되는 세션
  데몬이 일반 업데이트와 호스트 재시작을 넘겨 터미널과 에이전트를 계속
  살려 둡니다. 명시적인 **Stop & Quit**만이 세션을 끝냅니다.
- **로컬 우선, 자체 호스팅.** 상태는 각 호스트에 로컬로 저장됩니다. 호스팅
  서비스도 텔레메트리도 없으며, iCode 자체는 모델 API를 호출하지 않습니다.

## 지원하는 harness

| Harness | 실행 | 활동 | 재개 |
|---|---|---|---|
| **Claude Code** | `claude` | Hooks, OSC 7501, 제목 | `--resume` / `--continue` |
| **Codex** | `codex` | OSC 7501, 제목 | `resume` / `resume --last` |
| **OpenCode** | `opencode` | 관리 TUI 플러그인 | `--session` / `--continue` |
| **Pi** | `pi` | OSC 7501, 제목 | `--session` |
| **Antigravity** | `agy` | `agy acp` 기반 구조화 채팅, 터미널 세션은 수명 주기 상태 | `--conversation` / `--continue` |

## 설치

[Releases 페이지](https://github.com/icodehq/icode-workbench/releases/latest)에서
최신 데스크톱 설치 프로그램을 내려받으세요.

| 플랫폼 | 설치 프로그램 |
|---|---|
| **Windows x64** | NSIS 설치 프로그램 (`.exe`) |
| **Linux x64 (WSL2/WSLg)** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg 또는 zip |

현재 모든 플랫폼의 릴리스 빌드는 서명되지 않았습니다. Android/iOS 미리보기
빌드는 [English README](README.md)의
[Mobile companion install (preview)](README.md#mobile-companion-install-preview)를
참고하세요. iCode는 pre-1.0이며 기능과 저장 구조는 릴리스마다 바뀔 수 있습니다.

## 더 알아보기

- [English README](README.md) (기준 문서)
- [Changelog](CHANGELOG.md) · [Privacy](PRIVACY.md) · [Contributing](.github/CONTRIBUTING.md) · [Translations](TRANSLATIONS.md)

> 이 번역은 AI가 작성한 개요입니다. 영어판과 다를 경우 영어판이 우선합니다.
