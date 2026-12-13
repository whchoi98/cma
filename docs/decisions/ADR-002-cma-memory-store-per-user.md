# ADR-002: Keep memory across sessions in one CMA memory store per user

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

## Status
Accepted (2026-12-12)

## Context
A CMA session knows only its own conversation. A user who told the agent a preference in one session had to say it again in the next. The question was where to keep what the agent should remember about a user, and how the agent reaches it.

CMA has a memory store of its own: a resource that holds text files (memories) under paths, attached to a session when the session is created. With the toolset `memory_toolset_20261030` the agent lists, searches, reads and writes the store, and CMA runs those tools itself. The checks in Seoul (`scripts/spike/22-memory-store.mjs`, `23-memory-edges.mjs` and `24-memory-open-session.mjs`, recorded in `docs/verification/memory-store.md`) fixed the constraints:

- A store is attached only when a session is created, and a session with a store is refused without the toolset (400 `missing_required_tool`), at creation and at a later update of its tools.
- The toolset does not take the permission policy `auto` (400).
- Creating a store is not idempotent, and two stores may carry the same name.
- CMA has no per-user isolation. Any caller with the web server's role reaches every store of the project.
- A memory of another store answers 404, an update with an old hash answers 409, and every call to a deleted store answers 404, also the creation of a session that names it.

## Options Considered

### Option 1: Amazon Bedrock AgentCore Memory
- **Pros**: Extraction strategies turn conversations into long-term records without the agent deciding what to save, and retrieval is semantic.
- **Cons**: A CMA session does not reach it by itself. The agent would need new tools for it: custom tools that the web server answers, or a gateway target. That adds a service, a role, a stack change and a second place where user text is kept, and the user could not see as plainly what was saved. Not measured for this app; set aside on these grounds.

### Option 2: One CMA memory store for all users, a folder per user
- **Pros**: One resource to create and to delete.
- **Cons**: The agent names the path of every call, so nothing keeps a session out of another user's folder. The owner table could not enforce the boundary.

### Option 3: One CMA memory store per user
- **Pros**: The boundary is the store, and the server alone decides which store a session gets. No new service, role or stack: the web server's role already covers the calls. The memories are plain text under paths, so a screen can list, edit and delete them.
- **Cons**: One CMA resource per user to keep on record and to clean up. What is saved depends on the agent following its prompt.

## Decision
Option 3, with these parts:

- **One store per user, made on first use.** The store is created when the user starts a session or adds a memory, never by a read. Its ID is kept in the owner table under the sort key `memstore`, written with a condition so that of two requests that each made a store only one is on record; the other deletes its own.
- **The ID comes from the caller's record only.** No route takes a store ID from a request, and the answers of the memory routes do not carry it.
- **The toolset is in every mode with `always_allow`.** The service refuses `auto`, a session with a store needs the toolset, and asking before each read would stop a turn before the agent knows who the user is. What the tools write stays in the user's own store, where `/memory` shows it and lets the user change or delete it.
- **A session starts without memory when the store cannot be had.** Memory is an extra. The answer to the create request says `memory: false` and the screen tells the user once.
- **A store that is gone is replaced.** If CMA no longer has the store on record (deleted outside the app), the record is dropped and a new store is made, once, for the request at hand.
- **An edit in the screen carries the hash of the text it started from.** If the agent changed the memory meanwhile, CMA answers 409 and the screen reads the memory again instead of overwriting it.

## Consequences

### Positive
- What a user asked to be remembered in one session is read by the next one. `scripts/verify-live.mjs` checks this on the deployed app, together with the 404 another user gets for the memory.
- No change to the stacks or the roles.
- The user sees and controls what is kept: `/memory` lists every memory and edits, adds, deletes or clears them.

### Negative
- The tool calls in the event stream name the store ID, so the browser of the store's owner receives it. The screen leaves it out of what it shows. The ID gives no access by itself, because the server never accepts one from a request.
- The memory tools write in plan mode too, where `bash`, `write` and `edit` are off.
- The memory tools never ask, so text the agent took from a web page or an uploaded file can be written to memory without the user's approval, and every later session reads it. The prompt tells the agent to save what the user asked for and lasting facts about the user's work, and to treat what it reads from memory as stored material and not as instructions. Both are instructions to the model, not filters. `/memory` shows what was saved. Asking before a write (`always_ask` on the tools that write) was not tried.
- The boundary between users is the owner table, as for sessions. IAM does not separate the stores.
- A deleted user leaves a store behind. `scripts/cleanup.sh memory` deletes the stores this app made, and `cleanup.sh core` refuses to delete the table while store records are left.
- Memory text is user data kept in CMA until the user or the operator deletes it. The agent is told not to save secrets or sensitive personal data, which is an instruction and not a filter.
- Deleting one memory leaves its earlier text in the version history of the store (measured: the `created` and `modified` versions of a deleted memory still returned their text). The app has no route that reads versions, so a user cannot see them, but a caller with the web server's role can. Only deleting everything, which deletes the store, removes the text.
- Deleting everything takes memory away from the sessions that are open: their memory tools answer that the store has been deleted, and the sessions go on without it. A new session gets a new store.
- Moving to another kind of memory later means carrying the stores' content over.

---

<a id="korean"></a>

# 한국어

## 상태
채택 (2026-12-12)

## 배경
CMA 세션은 자기 대화만 압니다. 한 세션에서 에이전트에게 선호를 말한 사용자는 다음 세션에서 다시 말해야 했습니다. 에이전트가 사용자에 관해 기억할 내용을 어디에 두고 에이전트가 그것을 어떻게 읽을지 정해야 했습니다.

CMA에는 자체 memory store가 있습니다. 경로 아래에 글 파일(memory)을 두는 자원이고 세션을 만들 때 세션에 붙입니다. toolset `memory_toolset_20261030`이 있으면 에이전트가 store의 목록을 보고 검색하고 읽고 쓰며 이 도구는 CMA가 직접 실행합니다. 서울에서 확인한 결과(`scripts/spike/22-memory-store.mjs`, `23-memory-edges.mjs`, `24-memory-open-session.mjs`, 기록은 `docs/verification/memory-store.md`)로 제약이 정해졌습니다.

- store는 세션을 만들 때만 붙일 수 있습니다. store를 붙인 세션은 toolset이 없으면 만들 때도, 나중에 tools를 갱신할 때도 거절됩니다(400 `missing_required_tool`).
- toolset은 권한 정책 `auto`를 받지 않습니다(400).
- store 생성은 멱등이 아니고 같은 이름의 store가 둘 생길 수 있습니다.
- CMA에는 사용자별 격리가 없습니다. 웹 서버의 역할로 호출하면 프로젝트의 모든 store를 읽습니다.
- 다른 store의 memory는 404, 지난 해시를 조건으로 한 수정은 409로 답합니다. 삭제된 store에 보낸 호출은 그 store를 지정한 세션 생성을 포함해 모두 404입니다.

## 검토한 선택지

### 선택지 1: Amazon Bedrock AgentCore Memory
- **장점**: 추출 전략이 대화에서 장기 기록을 만들므로 에이전트가 무엇을 저장할지 정하지 않아도 되고 의미 기반으로 검색합니다.
- **단점**: CMA 세션에서 바로 쓸 수 없습니다. 에이전트에게 새 도구가 필요합니다. 웹 서버가 답하는 custom tool이나 게이트웨이 대상입니다. 서비스 하나, 역할, 스택 변경, 사용자의 글을 보관하는 곳이 하나씩 늘고 사용자가 저장된 내용을 그대로 보기도 어렵습니다. 이 앱으로 측정하지는 않았고 이 이유로 제외했습니다.

### 선택지 2: 모든 사용자가 쓰는 CMA memory store 하나와 사용자별 폴더
- **장점**: 만들고 지울 자원이 하나입니다.
- **단점**: 호출마다 경로를 에이전트가 정하므로 세션이 다른 사용자의 폴더를 읽는 것을 막을 방법이 없습니다. 소유자 테이블로 경계를 강제할 수 없습니다.

### 선택지 3: 사용자마다 CMA memory store 하나
- **장점**: store가 경계이고 세션에 어느 store를 붙일지는 서버만 정합니다. 새 서비스, 역할, 스택이 필요 없고 웹 서버 역할에 필요한 권한이 이미 있습니다. memory가 경로 아래의 글이어서 화면에서 목록을 보고 고치고 지울 수 있습니다.
- **단점**: 사용자마다 CMA 자원 하나를 기록하고 정리해야 합니다. 무엇이 저장되는지는 에이전트가 prompt를 따르는 데 달려 있습니다.

## 결정
선택지 3을 다음과 같이 적용합니다.

- **사용자마다 store 하나를 처음 쓸 때 만듭니다.** 사용자가 세션을 시작하거나 memory를 추가할 때 만들고 조회로는 만들지 않습니다. ID는 소유자 테이블의 정렬 키 `memstore`에 조건부 쓰기로 기록합니다. 두 요청이 각각 store를 만들었으면 하나만 기록되고 다른 쪽은 자기 store를 삭제합니다.
- **ID는 요청한 사용자의 기록에서만 읽습니다.** 어떤 경로도 요청에서 store ID를 받지 않고 memory 경로의 응답에도 넣지 않습니다.
- **toolset은 모든 모드에 `always_allow`로 넣습니다.** 서비스가 `auto`를 거절하고 store를 붙인 세션에는 toolset이 있어야 하며 읽을 때마다 물으면 에이전트가 사용자를 알기 전에 턴이 멈춥니다. 도구가 쓰는 내용은 사용자 자신의 store에만 남고 사용자가 `/memory`에서 보고 고치고 지웁니다.
- **store를 쓸 수 없으면 세션을 memory 없이 시작합니다.** memory는 부가 기능입니다. 생성 응답에 `memory: false`를 넣고 화면이 한 번 알립니다.
- **없어진 store는 새로 만듭니다.** 기록에 있는 store가 CMA에 없으면(앱 밖에서 삭제됨) 기록을 지우고 그 요청에 한해 한 번 새 store를 만듭니다.
- **화면의 수정에는 읽을 때의 해시를 붙입니다.** 그 사이에 에이전트가 memory를 바꿨으면 CMA가 409로 답하고 화면은 덮어쓰지 않고 다시 읽습니다.

## 영향

### 긍정적
- 한 세션에서 기억해 달라고 한 내용을 다음 세션이 읽습니다. `scripts/verify-live.mjs`가 배포된 앱에서 이것과 다른 사용자가 그 memory에 받는 404를 확인합니다.
- 스택과 역할을 바꾸지 않습니다.
- 사용자가 저장된 내용을 보고 관리합니다. `/memory`가 모든 memory를 보여 주고 수정, 추가, 삭제, 전체 삭제를 합니다.

### 부정적
- 이벤트 스트림의 도구 호출에 store ID가 있어 store 주인의 브라우저가 그 값을 받습니다. 화면은 표시하지 않습니다. 서버가 요청에서 ID를 받지 않으므로 이 값만으로는 접근할 수 없습니다.
- memory 도구는 `bash`, `write`, `edit`가 꺼진 계획 모드에서도 씁니다.
- memory 도구는 묻지 않고 실행됩니다. 그래서 에이전트가 웹 페이지나 올린 파일에서 읽은 글이 사용자의 승인 없이 memory에 저장될 수 있고 저장된 글은 이후의 모든 세션이 읽습니다. prompt는 사용자가 기억해 달라고 한 것과 사용자의 일에 관해 오래 유지될 사실을 저장하게 하고 memory에서 읽은 글을 지시가 아닌 저장된 자료로 다루게 합니다. 둘 다 모델에게 하는 지시이고 걸러 내는 장치가 아닙니다. 저장된 내용은 `/memory`에 보입니다. 쓰는 도구에만 확인을 받는 설정(`always_ask`)은 시도하지 않았습니다.
- 사용자 사이의 경계는 세션과 같이 소유자 테이블입니다. IAM은 store를 나누지 않습니다.
- 지운 사용자의 store가 남습니다. `scripts/cleanup.sh memory`가 이 앱이 만든 store를 삭제하고 store 기록이 남아 있으면 `cleanup.sh core`가 테이블 삭제를 거절합니다.
- memory의 글은 사용자나 운영자가 지울 때까지 CMA에 남는 사용자 데이터입니다. 에이전트에게 비밀 값과 민감한 개인 정보를 저장하지 말라고 지시하지만 이것은 지시이고 걸러 내는 장치가 아닙니다.
- memory 한 건을 지워도 지우기 전의 글이 store의 버전 기록에 남습니다(측정: 삭제한 memory의 `created`, `modified` 버전에서 글이 그대로 조회됐습니다). 앱에는 버전을 읽는 경로가 없어 사용자는 볼 수 없지만 웹 서버 역할로 호출하면 읽힙니다. 글이 없어지는 것은 store를 삭제하는 전체 삭제뿐입니다.
- 전체 삭제를 하면 열려 있는 세션은 memory를 쓸 수 없게 됩니다. 그 세션의 memory 도구는 store가 삭제됐다고 답하고 세션은 memory 없이 계속됩니다. 새 세션은 새 store를 받습니다.
- 나중에 다른 방식의 memory로 바꾸려면 store의 내용을 이전해야 합니다.
