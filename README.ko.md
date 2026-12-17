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

<h3 align="center">에이전트 함대를 운영하세요. 판단은 당신에게.</h3>

<p align="center">
  iCode Workbench는 Claude Code, Codex, OpenCode, Pi를 위한 오픈 소스 에이전트
  개발 환경입니다. 로컬, WSL, 원격 호스트를 하나의 워크벤치로 사용하며 실제
  터미널과 Git 워크트리, 그리고 에이전트가 작업한 곳에서의 리뷰를 제공합니다.
  터미널은 분리된 host가 소유하므로 창을 닫거나 앱을 종료해도 에이전트는
  멈추지 않습니다.
</p>

<p align="center">
  <strong>텔레메트리 없음. 클라우드 계정 없음. 분석 없음.</strong><br/>
  iCode에는 호스팅 서비스, 설치 ID, 분석 엔드포인트가 없으며 앱 안에서 모델 API도
  호출하지 않습니다.
  <a href="PRIVACY.md">모든 외부 요청 보기 →</a>
</p>

## iCode Workbench를 선택하는 이유

- **모든 호스트를 하나의 워크벤치에.** 로컬 호스트, 관리형 WSL 게스트, `icodelet`으로
  등록한 원격 머신이 하나의 사이드바를 공유합니다. 에이전트는 코드가 있는 곳에서
  실행됩니다.
- **워크트리가 작업의 단위.** 각 저장소에는 기본 체크아웃 하나와 임의 개수의 관리형
  Git 워크트리가 있습니다. 세션, 파일, diff, 히스토리는 연 워크트리에 한정되므로
  병렬 작업이 같은 체크아웃을 수정하지 않습니다.
- **채팅 재구현이 아닌 실제 터미널.** 모든 세션은 harness 자체의 TUI를 실제 PTY에서
  실행하며 스크롤백, 색상, 링크, 권한 프롬프트를 그대로 유지합니다. 분리된 host가
  프로세스를 소유하므로 창을 닫아도 세션은 계속 실행됩니다.
- **에이전트가 작업한 곳에서 리뷰.** 인스펙터에 Changes, Files, History가 상시
  표시되고, diff는 터미널 옆 중앙 탭에서 열립니다. 스테이지, 언스테이지, 폐기,
  커밋, amend, 풀, 푸시, 게시, 병합 충돌 해결을 워크벤치를 떠나지 않고 처리합니다.
- **파일과 미리보기.** Files 패널은 인라인 필터링, 이름/종류/수정 시간 정렬, 폴더
  스코프, 무시/숨김 파일 토글, 실시간 watch, OS에서 드래그 앤 드롭한 파일의 청크
  업로드(취소·재시도·실행 취소), 폴더 메뉴에서 일반 터미널 탭 열기를 지원합니다.
  HTML, Markdown, CSV/TSV, Office, PDF, 이미지, 오디오·비디오를 워크벤치에서 미리
  볼 수 있고 HTML에는 Design Mode 주석 기능도 있습니다.

- **화면 스크래핑 없는 상태 표시.** Claude Code hooks, OpenCode의 관리형 TUI
  플러그인, Codex와 Pi의 네이티브 OSC 7501이 활동 상태를 제공합니다: 작업 중,
  확인 필요, 권한 필요, 완료, 중지됨, 실패. 세션 행에는 상태 색점과 한 줄 상태가
  표시되고, Attention 목록은 처리할 세션을 모아 줍니다.
- **로컬 우선, 자체 호스팅.** 상태는 각 호스트의 SQLite에 저장됩니다. 호스팅
  서비스도, 텔레메트리도 없고 iCode는 모델 API를 호출하지 않습니다. harness가 자체
  자격 증명을 보유하고 사용자가 설정한 엔드포인트와 통신합니다.
- **데스크톱과 브라우저, 같은 데이터.** 데스크톱 앱은 host와 API를 내장합니다. 같은
  웹 클라이언트를 `icode-api`로 제공해 브라우저 로그인, 반응형 모바일 레이아웃,
  관리자/멤버 역할을 지원할 수 있습니다.

## 지원하는 harness

| Harness | 활동 소스 | 재개 |
|---|---|---|
| **Claude Code** | 관리형 hooks, OSC 7501, 터미널 제목 | `--resume` / `--continue` |
| **Codex** | OSC 7501, 터미널 제목 | `resume` / `resume --last` |
| **OpenCode** | 관리형 TUI 플러그인 | `--session` / `--continue` |
| **Pi** | OSC 7501, 터미널 제목 | `--session` |

감지는 대상 인식형 삼상태입니다: 사용 가능, 실제 프로브 후 사용 불가, 재시도 가능한
감지 실패. Windows에 설치되었지만 WSL 배포판 안에는 없는 CLI도 올바르게 구분합니다.
**Start without prompts**를 명시적으로 선택한 세션은 해당 harness 자체의 비대화형
모드를 사용하며, iCode는 권한 프롬프트에 대신 답하지 않습니다.

## 설치

최신 설치 프로그램을 [Releases 페이지](https://github.com/icodehq/icode-workbench/releases/latest)에서
다운로드하세요:

| 플랫폼 | 산출물 |
|---|---|
| **Windows x64** | NSIS 설치 프로그램 (`.exe`) |
| **Linux x64** | AppImage, deb, rpm |
| **macOS x64 / arm64** | dmg 또는 zip |

설정 → 업데이트에서 새 버전을 확인, 다운로드, 설치할 수 있고 Windows에서는
업데이트가 자동으로 설치된 뒤 자동으로 다시 시작됩니다. iCode는 아직 pre-1.0이므로
기능과 저장 구조가 버전에 따라 바뀔 수 있습니다.

## 소스에서 빌드

**요구 사항:** Node 24.x(`.nvmrc`에 24.15.0 고정), Corepack과 pnpm 11.16.0,
Go 1.26, Git, 그리고 `PATH`에 하나 이상의 harness. Linux에는 `build-essential`과
`python3`, macOS에는 Xcode Command Line Tools도 필요합니다.

```bash
git clone https://github.com/icodehq/icode-workbench.git
cd icode-workbench
corepack enable
(cd web && pnpm install --frozen-lockfile)
(cd desktop/renderer && pnpm install --frozen-lockfile)
(cd desktop && pnpm install --ignore-workspace --frozen-lockfile --config.strict-dep-builds=false)
(cd server && go build ./...)
node desktop/scripts/package.cjs --platform linux --arch x64   # 또는 win / mac
```

## 상태

iCode Workbench는 활발히 개발 중이며 빠르게 반복하고 있습니다. 기능, 저장 구조,
패키징 방식은 버전에 따라 바뀔 수 있습니다. 실제 작업에는 일반적인 Git 습관을
따르고, 업그레이드 전에 [변경 로그](CHANGELOG.md)를 확인하세요.

> 이 문서는 번역된 개요입니다. 권위 있는 원문은 [English README](README.md)이며,
> 전체 세부 사항은 영어판을 따릅니다.

[English README](README.md) · [기여하기](.github/CONTRIBUTING.md) ·
[보안](SECURITY.md) · [번역](TRANSLATIONS.md) · [변경 로그](CHANGELOG.md)
