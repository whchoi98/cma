# Frontend / 프론트엔드 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
The screen is a single-page React app that esbuild bundles into `web/dist/` and the web server serves. It lists the sessions of the signed-in user, builds one conversation from CMA events, and installs as a PWA whose service worker caches only the frame of the app.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Entry | `web/ui/main.jsx` | Renders `App` and loads the style sheet. |
| App frame | `web/ui/App.jsx` | Places the session list, the conversation and the side panel, and keeps the open session in the address hash (`#/s/<id>`). |
| API client | `web/ui/api.js` | A `fetch` wrapper that adds `X-CMA-Desk: 1` to every request other than GET, the error type `ApiError`, and `openStream` on `EventSource`. |
| Stream connection | `web/ui/connection.js` | Opens the stream, waits for `ready`, reads the events so far, hands on the frames, and opens the stream again when it ends or fails. |
| Conversation state | `web/ui/state.js` | The pure function `reduce`, from CMA events to what the screen shows. |
| Slash commands | `web/ui/commands.js` | The local commands of the prompt and `skillMessage`, the message that starts a Skill. |
| Custom tool answers | `web/ui/custom.js` | What the screen sends for a call of `TodoWrite`, `AskUserQuestion` or `ExitPlanMode`, what it reads back from a result to show the answers and the outcome of a plan, and the text of the go-ahead message that is not shown as a line of the user. |
| Memory dialog state | `web/ui/memory.js` | The state of the `/memory` dialog as a reducer (`reduceMemory`), the checks of a path and a size before a request is sent, and the rows of the list. |
| Attachments | `web/ui/attach.js` | Splits dropped or pasted files into images and other files, shrinks an image until it fits in a message, and cleans the name of a file to upload. |
| Export | `web/ui/export.js` | Writes the conversation as Markdown for `/export`. |
| Settings | `web/ui/settings.js` | Five values under one storage key, `cmad.settings`: language, theme, notifications and the open state of the two side areas. |
| Strings | `web/ui/i18n.js` | The English and Korean strings of the screen. |
| PWA | `web/ui/pwa.js` | Service worker registration, install, notifications, the app badge, and a check for a new version every 15 minutes. |
| Service worker | `web/ui/sw.js` | Together with `web/ui/sw-logic.js` it keeps the frame (page, script, style sheet, fonts, icons) and leaves `/api/`, `/auth/` and `/healthz` to the browser. |
| Build | `web/build-ui.mjs` | Bundles `web/ui/main.jsx` with content hashes in the file names, fills `index.html`, copies the icons and the manifest, bundles the service worker and writes `build.json`. |
| Manifest | `web/ui/manifest.webmanifest` | The name, icons and display settings of the installed app. |

### 3. Key Decisions
- React is bundled by esbuild, with no TypeScript and no CSS framework. `web/build-ui.mjs` writes file names with content hashes under `assets/`, which the server answers with a one-year immutable cache, while the page, `sw.js` and the manifest are answered with `no-cache`.
- The conversation is a pure function of the events. `reduce` in `web/ui/state.js` changes nothing for an event it has already seen, so the stream, the event list after a reconnect and a reload all end in the same state.
- The stream is opened before the history is read, because the CMA stream carries only what happens after it opens. `web/ui/connection.js` reads the list again on every reconnect, stops trying on `not_found` and `unauthorized`, and gives a page that was hidden for 30 seconds a new stream.
- The service worker keeps the frame and nothing else: no API answer, no stream and nothing of a conversation.
- The browser remembers five settings under one key and nothing of a conversation. The open session is in the address hash.
- Rules that can be written as functions live outside the components (`web/ui/keys.js`, `web/ui/permission.js`, `web/ui/progress.js`, `web/ui/format.js`) and are tested with `node --test`. The browser test in `web/tests/browser.test.js` runs only when `CMA_UI_PLAYWRIGHT` names the folder of a Playwright package and is skipped otherwise.
- The screen answers the calls of the custom tools. A task list is answered without a question, a question or a plan through a dialog, and each answer goes out once the session waits for it, the way a permission answer does. A line typed in bash mode (`!`) is allowed without a second question only when the first `bash` call after it carries exactly the typed command (`typedBashCall` in `web/ui/permission.js`).
- An image is sent inside the message and is never stored; any other file is uploaded to the session folder and its path is put in the prompt. The list after `@` holds the files of the session.
- `/memory` talks to the server, not to the session. Its dialog keeps its state in a reducer outside the component, sends one request at a time, checks a path with the rules of the service before it asks the server, and sends an edit with the hash of the text it opened. On `conflict` it keeps what the user typed, says that the memory changed and offers to read it again, also while the user goes on typing. An answer that arrives late does not replace what the user has started since: nothing is offered before the first read of the list has answered, nothing else starts while a request runs, and a memory that was read again is dropped when its editor is no longer open. On `not_found` the list is read again with the refusal, so a memory that was deleted elsewhere leaves the list. The command is left out of the menu when `GET /api/config` says `memory: false`, and a session that started without memory is announced once.

### 4. Code Pointers
- `web/ui/state.js` -- `initialState` and `reduce`
- `web/ui/connection.js` -- the order of stream, `ready`, list and frames, and the reconnection
- `web/ui/api.js` -- every call the screen makes to the server
- `web/ui/commands.js` -- the list of commands and how a typed line is parsed
- `web/ui/custom.js` -- `answerBody`, `planBody`, `autoAnswers` and `waitsForUser`
- `web/ui/memory.js` -- `reduceMemory`, `pathProblem`, `contentProblem` and `memoryOptions`
- `web/ui/sw-logic.js` -- `shouldHandle`: what the worker caches and what it leaves to the browser
- `web/build-ui.mjs` -- the build steps and the placeholders of the page
- `web/tests/state.test.js` -- the tests of the reducer

### 5. Cross-references
- Related modules: [UI](ui.md) for how the screen looks, [API](api.md) for the server the screen calls, [Security](security.md) for the content security policy the screen runs under
- Related ADRs: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md` (the go-ahead message after an approved plan, which the screen leaves out of the transcript and of the prompt history), `docs/decisions/ADR-002-cma-memory-store-per-user.md` (memory across sessions, which `/memory` shows and changes). The other reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
화면은 React로 만든 단일 페이지 앱입니다. esbuild가 `web/dist/`로 묶고 웹 서버가 제공합니다. 로그인한 사용자의 세션 목록을 보여 주고 CMA 이벤트로 대화를 구성하며 PWA로 설치됩니다. service worker는 앱의 틀만 캐시합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 시작점 | `web/ui/main.jsx` | `App`을 렌더링하고 스타일시트를 읽습니다. |
| 앱의 틀 | `web/ui/App.jsx` | 세션 목록, 대화, 보조 창을 배치하고 열린 세션을 주소의 hash(`#/s/<id>`)에 둡니다. |
| API 클라이언트 | `web/ui/api.js` | GET이 아닌 요청에 `X-CMA-Desk: 1`을 붙이는 `fetch` 래퍼, 오류 형식 `ApiError`, `EventSource`를 쓰는 `openStream`이 있습니다. |
| 스트림 연결 | `web/ui/connection.js` | 스트림을 열고 `ready`를 기다린 뒤 지금까지의 이벤트를 읽고 스트림의 이벤트를 넘깁니다. 스트림이 끝나거나 실패하면 다시 엽니다. |
| 대화 상태 | `web/ui/state.js` | CMA 이벤트에서 화면에 보일 상태를 만드는 순수 함수 `reduce`입니다. |
| 슬래시 명령 | `web/ui/commands.js` | 입력 상자의 로컬 명령과 Skill을 시작하는 메시지를 만드는 `skillMessage`가 있습니다. |
| Custom tool 답 | `web/ui/custom.js` | `TodoWrite`, `AskUserQuestion`, `ExitPlanMode` 호출에 화면이 보내는 답을 만들고, 결과에서 사용자의 답과 계획의 처리 결과를 읽어 표시합니다. 사용자의 줄로 표시하지 않는 진행 지시 메시지의 문구도 여기에 있습니다. |
| memory 대화상자의 상태 | `web/ui/memory.js` | `/memory` 대화상자의 상태를 reducer(`reduceMemory`)로 두고 요청을 보내기 전에 경로와 크기를 검사하며 목록의 줄을 만듭니다. |
| 첨부 | `web/ui/attach.js` | 놓거나 붙여 넣은 파일을 이미지와 그 밖의 파일로 나누고, 이미지를 메시지에 들어갈 크기로 줄이고, 업로드할 파일의 이름을 정리합니다. |
| 내보내기 | `web/ui/export.js` | `/export`가 저장하는 Markdown 대화 기록을 만듭니다. |
| 설정 | `web/ui/settings.js` | 저장 키 하나(`cmad.settings`)에 값 다섯 개를 둡니다. 언어, 테마, 알림, 양쪽 영역의 열림 상태입니다. |
| 문구 | `web/ui/i18n.js` | 화면의 영어와 한국어 문구입니다. |
| PWA | `web/ui/pwa.js` | service worker 등록, 설치, 알림, 앱 배지, 15분마다의 새 버전 확인을 맡습니다. |
| service worker | `web/ui/sw.js` | `web/ui/sw-logic.js`와 함께 앱의 틀(페이지, 스크립트, 스타일시트, 글꼴, 아이콘)만 캐시하고 `/api/`, `/auth/`, `/healthz`는 브라우저에 맡깁니다. |
| 빌드 | `web/build-ui.mjs` | `web/ui/main.jsx`를 묶어 파일 이름에 내용 해시를 붙이고 `index.html`을 채우며 아이콘과 manifest를 복사하고 service worker를 묶은 뒤 `build.json`을 씁니다. |
| manifest | `web/ui/manifest.webmanifest` | 설치된 앱의 이름, 아이콘, 표시 설정입니다. |

### 3. 주요 결정
- React를 esbuild로 묶고 TypeScript와 CSS 프레임워크는 쓰지 않습니다. `web/build-ui.mjs`가 `assets/` 아래에 내용 해시가 붙은 이름으로 파일을 쓰고 서버는 이 파일에 1년짜리 immutable 캐시로 응답합니다. 페이지와 `sw.js`와 manifest에는 `no-cache`로 응답합니다.
- 대화 상태는 이벤트만으로 정해집니다. `web/ui/state.js`의 `reduce`는 이미 본 이벤트에는 상태를 바꾸지 않으므로 스트림, 다시 연결한 뒤의 이벤트 목록, 새로 고침이 모두 같은 상태가 됩니다.
- 지난 이벤트를 읽기 전에 스트림을 먼저 엽니다. CMA 스트림에는 열린 뒤의 이벤트만 오기 때문입니다. `web/ui/connection.js`는 다시 연결할 때마다 목록을 다시 읽고 `not_found`와 `unauthorized`에는 재시도를 멈추며 30초 넘게 숨겨져 있던 페이지에는 스트림을 새로 엽니다.
- service worker는 앱의 틀만 캐시합니다. API 응답, 스트림, 대화 내용은 캐시하지 않습니다.
- 브라우저에는 키 하나에 설정 다섯 개만 저장하고 대화 내용은 저장하지 않습니다. 열린 세션은 주소의 hash에 있습니다.
- 함수로 쓸 수 있는 규칙은 컴포넌트 밖의 모듈(`web/ui/keys.js`, `web/ui/permission.js`, `web/ui/progress.js`, `web/ui/format.js`)에 두고 `node --test`로 테스트합니다. `web/tests/browser.test.js`의 브라우저 테스트는 `CMA_UI_PLAYWRIGHT`가 Playwright 패키지의 폴더를 가리킬 때만 실행되고 그렇지 않으면 건너뜁니다.
- Custom tool 호출에는 화면이 답합니다. 할 일 목록에는 묻지 않고 답하고 질문과 계획에는 대화상자로 답을 받습니다. 답은 권한 확인의 답과 같이 세션이 기다리는 상태가 된 뒤에 보냅니다. bash 모드(`!`)로 입력한 줄은 그 뒤 첫 `bash` 호출의 명령이 입력한 명령과 같을 때만 다시 묻지 않고 허용합니다(`web/ui/permission.js`의 `typedBashCall`).
- 이미지는 메시지 안에 넣어 보내고 저장하지 않습니다. 그 밖의 파일은 세션 폴더에 업로드하고 그 경로를 프롬프트에 적습니다. `@` 뒤의 목록에는 세션의 파일이 나옵니다.
- `/memory`는 세션이 아니라 서버와 통신합니다. 대화상자는 상태를 컴포넌트 밖의 reducer에 두고 요청을 한 번에 하나만 보냅니다. 경로는 서버에 묻기 전에 서비스의 규칙으로 검사하고 수정은 열었을 때의 글의 해시와 함께 보냅니다. `conflict`를 받으면 입력한 글을 그대로 두고 memory가 바뀌었다고 알린 뒤 다시 읽기를 제공하며 사용자가 계속 입력해도 이 안내를 유지합니다. 늦게 도착한 응답이 그 사이에 사용자가 시작한 작업을 대체하지 않게 합니다. 목록의 첫 조회가 끝나기 전에는 닫기만 제공하고 요청이 진행 중일 때는 다른 작업을 시작하지 않으며 다시 읽은 memory는 그 편집 화면을 이미 떠났으면 버립니다. `not_found`를 받으면 그 안내와 함께 목록을 다시 읽어 다른 곳에서 삭제된 memory를 목록에서 뺍니다. `GET /api/config`의 `memory`가 `false`면 이 명령을 메뉴에서 빼고 memory 없이 시작한 세션은 한 번 알립니다.

### 4. 코드 포인터
- `web/ui/state.js` -- `initialState`와 `reduce`
- `web/ui/connection.js` -- 스트림, `ready`, 목록, 이벤트의 순서와 다시 연결하는 방법
- `web/ui/api.js` -- 화면이 서버에 보내는 모든 호출
- `web/ui/commands.js` -- 명령 목록과 입력한 줄을 해석하는 방법
- `web/ui/custom.js` -- `answerBody`, `planBody`, `autoAnswers`, `waitsForUser`
- `web/ui/memory.js` -- `reduceMemory`, `pathProblem`, `contentProblem`, `memoryOptions`
- `web/ui/sw-logic.js` -- service worker가 캐시하는 것과 브라우저에 맡기는 것을 정하는 `shouldHandle`
- `web/build-ui.mjs` -- 빌드 순서와 페이지의 자리 표시자
- `web/tests/state.test.js` -- reducer의 테스트

### 5. 상호 참조
- 관련 모듈: 화면의 모양은 [UI](ui.md), 화면이 호출하는 서버는 [API](api.md), 화면에 적용되는 Content Security Policy는 [보안](security.md)에 있습니다.
- 관련 ADR: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`(계획 승인 뒤의 진행 지시 메시지. 화면은 대화 기록과 프롬프트의 입력 기록에서 뺍니다), `docs/decisions/ADR-002-cma-memory-store-per-user.md`(세션 사이의 기억. `/memory`가 보여 주고 바꿉니다). 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`
