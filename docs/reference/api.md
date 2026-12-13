# API / API 구성 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
The web server is the only API of the app: a Node.js `node:http` server that serves the screen, checks the login and turns browser requests into calls to the Claude Managed Agents (CMA) API on Amazon Bedrock. CMA calls are signed with an IAM role and CMA has no per-user isolation, so the server uses the role, keeps an owner record for every session and relays the event stream as Server-Sent Events (SSE).

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| HTTP server and router | `web/server.js` | Response headers, static files, `/auth/*`, the login check and the same-site check for `/api/*`, JSON bodies, error codes, shutdown. |
| Session routes | `web/sessions.js` | The routes under `/api/config` and `/api/sessions`: owner check, daily limit, messages with images, permission answers, answers to custom tools, mode change, title, files, uploads, delete. |
| Memory routes | `web/memory.js` | The routes under `/api/memory` and `createUserMemory`: which CMA memory store belongs to which user, made on first use, and what happens when the store on record is gone. |
| Custom tools | `web/tools.js` | The definitions of the three tools the screen answers, the content of a `user.message` (images, text, reminder blocks) and the result sentence of each answer. |
| Stream relay | `web/stream.js` | Writes CMA events as SSE: the events `ready`, `message` and `end`, and a keepalive comment every 10 seconds. |
| CMA client | `web/cma.js` | Wraps the session and memory store calls of the SDK, maps CMA errors to public codes and removes `sent_by` from events. |
| Owner store | `web/store.js` | Keeps the owner record of each session, the ID of each user's memory store and the per-day session count in DynamoDB. An in-memory store serves the sample mode. |
| Session files | `web/files.js` | Lists and opens the files under `outputs/<session id>/` in S3, saves an uploaded file under its `uploads/` folder, checks that a key is safe and sets the content type. |
| Skill list | `web/skills.js` | Reads the Skill folders and the head of each `SKILL.md` from S3 and caches the list for 60 seconds. |
| Configuration | `web/config.js` | Reads and checks the environment variables and reports every problem in one error. |
| Sample mode | `web/sample.js` | An in-memory stand-in for CMA that replays `web/sample-events.json` and keeps memory stores in the process with the answers of the real calls (409, 404). |
| Entry point | `web/index.js` | Builds the live or the sample dependencies, reads the cookie key, starts the server and handles `SIGTERM`. |

### 3. Key Decisions
- No framework. The server is `node:http` with a small router in `web/server.js` (`:name` segments and a trailing `*`), and its server-side dependencies are the Bedrock SDK, four AWS SDK clients and `jose`.
- The owner check runs first. Every route under `/api/sessions/:id` goes through `owned()`, which reads the caller's record from DynamoDB and answers 404 `not_found` before any CMA call when the session is not the caller's.
- Creating a session and sending an event are not retried (`{ maxRetries: 0 }`). A retry after a lost response would leave a second session behind.
- CMA does not replay past events on a new stream. The relay sends `ready` once the CMA stream is open, and the screen then reads the event list (`GET /api/sessions/:id/events`) before it applies the frames of the stream.
- Errors leave the server as a fixed set of codes (`ERROR_STATUS` in `web/server.js`). A 401 or 403 from CMA becomes `upstream_error`, and a 12-digit number in a CMA error message is replaced before the message is logged. The session object names the runtime and the role, so only its status is returned.
- A request that changes state (POST, PUT, DELETE) must carry the header `X-CMA-Desk: 1`, and when the browser sends `Origin` the value must be the origin of the app. A form on another site cannot set the header.
- The server writes what the agent reads. The screen sends only the user's choice for a custom tool (`POST /api/sessions/:id/custom`), and `customResult` turns it into the result sentence. Approving a plan is also a change of mode: the tools are updated first and the result is sent after it. A go-ahead `user.message` follows the result, because the `auto` policy refuses the first writing call when the approval arrives as a tool result only (ADR-001).
- Memory across sessions is one CMA memory store per user (ADR-002). The store is made when the user starts a session or adds a memory, and its ID is written to the owner table with a condition, because creating a store is not idempotent: of two requests that each made one, the one that lost the write deletes its own. No route takes a store ID from a request. A session is still created when the store cannot be had, and its answer says `memory: false`.
- An edit of a memory carries the SHA-256 of the text the user read (`POST /api/memory/:id`). CMA refuses the write with 409 when the agent changed the memory meanwhile, the server answers `conflict`, and the screen reads the memory again. A path that is taken is the same code.
- A store that CMA no longer has is replaced once. When a call answers 404 the server asks CMA whether the store exists, drops the record if it does not, and repeats the request with a new store. Any other 404 is passed on.
- An upload is one file per request (`PUT /api/sessions/:id/uploads/:name`), read as bytes, stored as `application/octet-stream` under `outputs/<session id>/uploads/` and nowhere else. The route exists only when the server can write files.
- The limits are in the code: 256 KiB for a JSON body (2 MiB for a message, which may carry four images; 512 KiB for a memory, whose text may be 102,400 bytes), 10 MiB for an upload, 100,000 characters for a message, and a number of new sessions per user and day (`SESSION_DAILY_LIMIT`, default 30, counted by the date in Korean time).

### 4. Code Pointers
- `web/server.js` -- `ERROR_STATUS`, `createRouter`, `sameSite`, `handleAuth`, `handleApi` and the shutdown
- `web/sessions.js` -- `registerSessionRoutes`, which registers every session route
- `web/memory.js` -- `createUserMemory` (`ensure`, `forgetIfGone`, `forSession`, `clear`), `registerMemoryRoutes` and `memoryPath`
- `web/tools.js` -- `CUSTOM_TOOLS`, `messageContent` and `customResult`
- `web/stream.js` -- `relayStream`, which writes the SSE frames
- `web/cma.js` -- `createCma`, the error mapping, `publicEvent` and `publicMemory`
- `web/store.js` -- the key layout, the conditional write of the daily count and `claimMemoryStore`
- `web/tests/sessions.test.js` -- the tests of the session routes
- `web/tests/memory.test.js` -- the tests of the memory routes and of the store of a user
- `docs/api-reference.md` -- every endpoint with its request and response

### 5. Cross-references
- Related modules: [Security](security.md) for the login and the owner boundary, [Frontend](frontend.md) for the caller of this API, [Agent · LLM](agent-llm.md) for the agent behind it, [Infrastructure](infrastructure.md) for the image and the Pods
- Related ADRs: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md` (why an approved plan is followed by a go-ahead message), `docs/decisions/ADR-002-cma-memory-store-per-user.md` (why memory is one CMA memory store per user). The other reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
웹 서버가 이 앱의 유일한 API입니다. `node:http`로 만든 Node.js 서버가 화면을 제공하고 로그인을 확인하며 브라우저의 요청을 Amazon Bedrock의 Claude Managed Agents(CMA) API 호출로 바꿉니다. CMA 호출은 IAM 역할로 서명해야 하고 CMA에는 사용자별 격리가 없으므로 서버가 그 역할로 호출하고 세션마다 소유자 기록을 두며 이벤트 스트림을 SSE(Server-Sent Events)로 전달합니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| HTTP 서버와 라우터 | `web/server.js` | 응답 헤더, 정적 파일, `/auth/*`, `/api/*`의 로그인 확인과 같은 사이트 확인, JSON 본문, 오류 코드, 종료 처리를 맡습니다. |
| 세션 경로 | `web/sessions.js` | `/api/config`와 `/api/sessions` 아래의 경로입니다. 소유자 확인, 하루 한도, 이미지를 붙인 메시지, 권한 응답, custom tool의 답, 모드 변경, 제목, 파일, 업로드, 삭제를 처리합니다. |
| memory 경로 | `web/memory.js` | `/api/memory` 아래의 경로와 `createUserMemory`입니다. 어느 CMA memory store가 어느 사용자의 것인지 정하고 처음 쓸 때 store를 만들며 기록에 있는 store가 없어졌을 때의 처리를 맡습니다. |
| Custom tool | `web/tools.js` | 화면이 답하는 도구 셋의 정의, `user.message`의 내용(이미지, 글, 안내 블록), 답마다 에이전트에게 보내는 결과 문장이 있습니다. |
| 스트림 전달 | `web/stream.js` | CMA 이벤트를 SSE로 씁니다. `ready`, `message`, `end` 이벤트와 10초마다의 keepalive 주석 줄이 있습니다. |
| CMA 클라이언트 | `web/cma.js` | SDK의 세션 호출과 memory store 호출을 감싸고 CMA 오류를 공개 코드로 바꾸며 이벤트에서 `sent_by`를 제거합니다. |
| 소유자 저장소 | `web/store.js` | 세션 소유자 기록, 사용자마다의 memory store ID, 하루 세션 수를 DynamoDB에 둡니다. 샘플 모드에서는 메모리 저장소를 씁니다. |
| 세션 파일 | `web/files.js` | S3의 `outputs/<세션 ID>/` 아래 파일의 목록과 내용을 제공하고 업로드한 파일을 그 안의 `uploads/` 폴더에 저장합니다. 키가 안전한지 확인하고 content type을 정합니다. |
| Skill 목록 | `web/skills.js` | S3에서 Skill 폴더와 각 `SKILL.md`의 앞부분을 읽고 목록을 60초 동안 캐시합니다. |
| 설정 | `web/config.js` | 환경 변수를 읽고 검사해 문제를 오류 하나로 모아 알립니다. |
| 샘플 모드 | `web/sample.js` | `web/sample-events.json`을 재생해 CMA를 대신하는 메모리 구현입니다. memory store도 프로세스 안에 두고 실제 호출과 같은 응답(409, 404)을 줍니다. |
| 시작점 | `web/index.js` | live 또는 sample 의존성을 만들고 쿠키 키를 읽은 뒤 서버를 시작하며 `SIGTERM`을 처리합니다. |

### 3. 주요 결정
- 프레임워크를 쓰지 않습니다. 서버는 `node:http`와 `web/server.js`의 작은 라우터(`:name` 세그먼트와 끝의 `*`)로 구성되고 서버 쪽 의존성은 Bedrock SDK, AWS SDK 클라이언트 넷, `jose`입니다.
- 소유자 확인을 가장 먼저 합니다. `/api/sessions/:id` 아래의 모든 경로는 `owned()`를 거칩니다. 이 함수가 DynamoDB에서 요청한 사용자의 기록을 읽고 그 사용자의 세션이 아니면 CMA를 호출하기 전에 404 `not_found`로 답합니다.
- 세션 생성과 이벤트 전송은 재시도하지 않습니다(`{ maxRetries: 0 }`). 응답을 받지 못한 요청을 다시 보내면 세션이 하나 더 남기 때문입니다.
- CMA는 새 스트림에 지난 이벤트를 다시 보내지 않습니다. 그래서 서버는 CMA 스트림이 열리면 `ready`를 보내고 화면은 그 뒤에 이벤트 목록(`GET /api/sessions/:id/events`)을 읽은 다음 스트림의 이벤트를 적용합니다.
- 오류는 정해진 코드로만 응답합니다(`web/server.js`의 `ERROR_STATUS`). CMA의 401과 403은 `upstream_error`로 바꾸고 CMA 오류 메시지의 12자리 숫자는 로그에 쓰기 전에 다른 문자열로 바꿉니다. 세션 객체에는 런타임과 역할의 이름이 있으므로 그중 상태만 응답합니다.
- 상태를 바꾸는 요청(POST, PUT, DELETE)에는 `X-CMA-Desk: 1` 헤더가 있어야 하고 브라우저가 `Origin`을 보내면 그 값이 앱의 origin과 같아야 합니다. 다른 사이트의 form은 이 헤더를 설정할 수 없습니다.
- 에이전트가 읽는 글은 서버가 씁니다. 화면은 custom tool에 사용자가 고른 것만 보내고(`POST /api/sessions/:id/custom`) `customResult`가 그것을 결과 문장으로 바꿉니다. 계획 승인은 모드 변경이기도 해서 tools를 먼저 갱신하고 결과를 그 뒤에 보냅니다. 결과 뒤에는 진행 지시 `user.message`를 보냅니다. 승인이 도구 결과로만 전달되면 `auto` 정책이 첫 쓰기 호출을 거절하기 때문입니다(ADR-001).
- 세션 사이의 기억은 사용자마다 CMA memory store 하나입니다(ADR-002). store는 사용자가 세션을 시작하거나 memory를 추가할 때 만들고 ID를 소유자 테이블에 조건부 쓰기로 기록합니다. store 생성이 멱등이 아니기 때문입니다. 두 요청이 각각 만들었으면 기록하지 못한 쪽이 자기 store를 삭제합니다. 어떤 경로도 요청에서 store ID를 받지 않습니다. store를 쓸 수 없어도 세션은 만들고 응답에 `memory: false`를 넣습니다.
- memory의 수정에는 사용자가 읽은 글의 SHA-256을 붙입니다(`POST /api/memory/:id`). 그 사이에 에이전트가 memory를 바꿨으면 CMA가 409로 쓰기를 거절하고 서버는 `conflict`로 답하며 화면은 memory를 다시 읽습니다. 이미 쓰이는 경로에 추가할 때도 같은 코드입니다.
- CMA에 없는 store는 한 번 새로 만듭니다. 호출이 404로 답하면 서버가 CMA에 store가 있는지 묻고 없으면 기록을 지운 뒤 새 store로 요청을 다시 보냅니다. 그 밖의 404는 그대로 응답합니다.
- 업로드는 요청 하나에 파일 하나입니다(`PUT /api/sessions/:id/uploads/:name`). 본문을 바이트로 읽어 `application/octet-stream`으로 `outputs/<세션 ID>/uploads/` 아래에만 저장합니다. 이 경로는 서버가 파일을 쓸 수 있을 때만 등록됩니다.
- 한도는 코드에 있습니다. JSON 본문은 256 KiB(이미지 넉 장까지 붙일 수 있는 메시지는 2 MiB, 글이 102,400바이트까지인 memory는 512 KiB), 업로드는 10 MiB, 메시지는 100,000자, 새 세션은 사용자마다 하루에 정해진 수(`SESSION_DAILY_LIMIT`, 기본 30, 한국 시간 날짜 기준)까지입니다.

### 4. 코드 포인터
- `web/server.js` -- `ERROR_STATUS`, `createRouter`, `sameSite`, `handleAuth`, `handleApi`, 종료 처리
- `web/sessions.js` -- 세션 경로 전체를 등록하는 `registerSessionRoutes`
- `web/memory.js` -- `createUserMemory`(`ensure`, `forgetIfGone`, `forSession`, `clear`), `registerMemoryRoutes`, `memoryPath`
- `web/tools.js` -- `CUSTOM_TOOLS`, `messageContent`, `customResult`
- `web/stream.js` -- SSE 프레임을 쓰는 `relayStream`
- `web/cma.js` -- `createCma`, 오류 코드 변환, `publicEvent`, `publicMemory`
- `web/store.js` -- 키 구성, 하루 세션 수의 조건부 쓰기, `claimMemoryStore`
- `web/tests/sessions.test.js` -- 세션 경로의 테스트
- `web/tests/memory.test.js` -- memory 경로와 사용자별 store의 테스트
- `docs/api-reference.md` -- 모든 endpoint의 요청과 응답

### 5. 상호 참조
- 관련 모듈: 로그인과 소유자 경계는 [보안](security.md), 이 API를 호출하는 쪽은 [프론트엔드](frontend.md), 이 API가 호출하는 에이전트는 [Agent · LLM](agent-llm.md), 이미지와 Pod는 [인프라](infrastructure.md)에 있습니다.
- 관련 ADR: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`(계획 승인 뒤에 진행 지시 메시지를 보내는 이유), `docs/decisions/ADR-002-cma-memory-store-per-user.md`(기억을 사용자마다 CMA memory store 하나로 둔 이유). 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`
