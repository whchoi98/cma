# Changelog

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-13

The first release: the state deployed and verified on 2026-12-13 (`docs/verification/deploy.md`).

### Added
- Add a browser terminal for Claude Managed Agents on Amazon Bedrock with a streamed transcript, tool call display, slash commands, a permission dialog, permission modes, and a status line
- Add per-session model selection among Opus 5.5, Sonnet 5.5, and Haiku 5.5
- Add two MCP tools for the agent: the Seoul open data server and Amazon Bedrock AgentCore Web Search, whose answers carry source links
- Add the Skills `seoul-briefing`, `seoul-chart`, and `seoul-report`, and a side panel that lists Skills, MCP servers, and output files
- Add the tool runner image on AgentCore Runtime (V2) with an output folder per session
- Add Cognito login with a signed session cookie; sign-up is disabled and `scripts/create-user.sh` creates users
- Add PWA installation with a service worker that caches the app shell only, and optional notifications
- Add staged deployment with `scripts/deploy.sh` on the path CloudFront, VPC origin, internal ALB, EKS Pod, with read-only verification scripts and `scripts/cleanup.sh`
- Add rotation of the origin verification value without refused requests (`scripts/deploy.sh rotate-origin`)
- Add a sample mode that runs the web server locally without AWS or login
- Add a task list, multiple-choice questions, and plan mode through three custom tools that the screen answers (`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`)
- Add bash mode (`!`), file mention (`@`), image attachment, and file upload to the session folder
- Add the commands `/cost`, `/context`, `/export`, `/copy`, `/rename`, `/theme`, `/config`, `/permissions`, `/todos`, and `/plan`
- Add a diff view for file edits and a content view for file writes, in the permission dialog and in the transcript
- Add an API reference, an onboarding guide, reference documents for each implementation layer, and a detailed architecture figure in the README
- Add memory across sessions: one memory store of Claude Managed Agents per user, attached to every session of that user, so that a new session reads what an earlier one saved; the calls of the memory tools are rows in the transcript
- Add the command `/memory`, which lists what the agent remembers about the user and edits, adds, deletes or clears it
- Add `scripts/cleanup.sh memory`, which deletes the memory stores this app made
- Add a Copy button under each answer, which puts the answer's text (Markdown) on the clipboard

### Changed
- Keep a stopping Pod serving for 20 seconds while the ALB takes it out of rotation
- Accept an email-form user name in `scripts/create-user.sh`
- Lower the user pool password minimum from 12 to 8 characters
- Send a line that starts with a path as a message instead of reporting an unknown command, so that a request typed after an uploaded file's path goes to the agent
- Send the go-ahead for an approved plan as a message after the approval result, so that auto mode runs the plan's commands instead of refusing the first one
- Have the agent judge web search results before it answers (relevance, date, who wrote the page, agreement between results), search again when they fall short, and say what one source alone supports and what it could not confirm

### Fixed
- Keep Japanese text out of answers that use web search: the agent searches Korean sites first for Korean topics, uses a page that is neither Korean nor English only when nothing else answers, and writes the title of such a page in Korean with its site and language

### Security
- Limit the tool runner's session connection to its own session
- Limit the web server's write access in the data bucket to the upload folder of each session
- Block commits that hold an environment identifier with `scripts/check-identifiers.sh` in the pre-commit hook
- Keep the ID of a user's memory store on the server: no route takes it from a request, the screen does not show it, and the identifier check blocks commits that hold one

---

<a id="korean"></a>

# 한국어

이 프로젝트의 모든 주요 변경 사항은 이 파일에 기록됩니다.
이 문서는 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)를 기반으로 하며,
[Semantic Versioning](https://semver.org/spec/v2.0.0.html)을 따릅니다.

## [Unreleased]

## [1.0.0] - 2026-12-13

첫 릴리스: 2026-12-13에 배포해 확인한 상태(`docs/verification/deploy.md`).

### Added
- Claude Managed Agents on Amazon Bedrock용 브라우저 터미널 추가: 스트리밍 대화 기록, 도구 호출 표시, 슬래시 명령, 권한 확인 상자, 권한 모드, 상태 줄
- 세션마다 Opus 5.5, Sonnet 5.5, Haiku 5.5 가운데 모델을 고르는 기능 추가
- 에이전트의 MCP 도구 두 가지 추가: 서울 공공데이터 서버와 답에 출처 링크가 붙는 Amazon Bedrock AgentCore Web Search
- Skill `seoul-briefing`, `seoul-chart`, `seoul-report`와 Skills, MCP 서버, 출력 파일을 보여 주는 옆 패널 추가
- 세션마다 출력 폴더를 따로 쓰는 AgentCore Runtime(V2)의 tool runner 이미지 추가
- 서명한 세션 쿠키를 쓰는 Cognito 로그인 추가: 가입은 비활성화하고 사용자는 `scripts/create-user.sh`로 생성
- 앱의 틀만 캐시하는 service worker와 선택형 알림을 갖춘 PWA 설치 추가
- CloudFront, VPC origin, 내부 ALB, EKS Pod 경로를 `scripts/deploy.sh`로 단계별 배포하는 기능과 읽기 전용 확인 스크립트, `scripts/cleanup.sh` 추가
- 요청 거절 없이 origin 확인 값을 교체하는 기능 추가(`scripts/deploy.sh rotate-origin`)
- AWS와 로그인 없이 웹 서버를 로컬에서 실행하는 샘플 모드 추가
- 화면이 답하는 custom tool 세 개(`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`)로 할 일 목록, 선택형 질문, 계획 모드 추가
- bash 모드(`!`), 파일 언급(`@`), 이미지 첨부, 세션 폴더로의 파일 업로드 추가
- 명령 `/cost`, `/context`, `/export`, `/copy`, `/rename`, `/theme`, `/config`, `/permissions`, `/todos`, `/plan` 추가
- 권한 확인 상자와 대화 기록에 파일 edit의 diff 표시와 write의 내용 표시 추가
- API 참조, 온보딩 안내, 구현 계층별 참조 문서, README의 상세 아키텍처 그림 추가
- 세션 사이의 기억 추가: 사용자마다 Claude Managed Agents의 memory store 하나를 그 사용자의 모든 세션에 연결해 새 세션이 이전 세션에서 저장한 내용을 읽음. memory 도구 호출은 대화 기록의 줄로 표시
- 에이전트가 사용자에 관해 기억하는 내용을 보고 수정, 추가, 삭제, 전체 삭제하는 명령 `/memory` 추가
- 이 앱이 만든 memory store를 삭제하는 `scripts/cleanup.sh memory` 추가
- 답마다 그 답의 글(Markdown)을 클립보드에 복사하는 복사 버튼 추가

### Changed
- 종료되는 Pod가 ALB에서 빠지는 20초 동안 요청을 계속 처리하도록 변경
- `scripts/create-user.sh`가 이메일 형태의 사용자 이름을 받도록 변경
- 사용자 풀의 암호 최소 길이를 12자에서 8자로 변경
- 경로로 시작하는 줄을 알 수 없는 명령으로 안내하지 않고 메시지로 전송: 올린 파일의 경로 뒤에 쓴 요청이 에이전트에 전달됨
- 승인한 계획의 진행 지시를 승인 결과 뒤에 메시지로 전송: auto mode가 계획의 첫 명령을 거절하지 않고 실행함
- 에이전트가 답하기 전에 웹 검색 결과를 판단하도록 변경(질문과의 관련, 게시일, 페이지를 쓴 곳, 결과 사이의 일치): 부족하면 다시 검색하고 출처가 하나뿐인 내용과 확인하지 못한 점을 답에 밝힘

### Fixed
- 웹 검색을 쓴 답에 일본어 글이 나오지 않도록 수정: 한국 주제는 한국 사이트에서 먼저 찾고, 한국어도 영어도 아닌 페이지는 다른 결과로 답할 수 없을 때만 쓰며, 그 페이지의 제목은 한국어로 옮겨 사이트와 언어를 함께 적음

### Security
- tool runner의 세션 연결 권한을 자기 세션으로 제한
- 데이터 버킷에서 웹 서버의 쓰기 권한을 세션별 업로드 폴더로 제한
- pre-commit hook의 `scripts/check-identifiers.sh`로 환경 식별자가 든 커밋 차단
- 사용자의 memory store ID를 서버에만 유지: 어떤 경로도 요청에서 받지 않고 화면에 표시하지 않으며 식별자 점검이 이 값이 든 커밋을 차단

[Unreleased]: https://github.com/whchoi98/cma/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/whchoi98/cma/releases/tag/v1.0.0
