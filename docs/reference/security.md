# Security / 보안 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
Access is limited at four places: one public entry through CloudFront, a Cognito login with a signed cookie, an owner record for every session because CMA has no per-user isolation, and IAM roles scoped to what each part needs. The repository is public, so no environment identifier and no secret value is committed.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Login and cookies | `web/auth.js` | The Cognito hosted UI with authorization code and PKCE, the ID token check with `jose`, and the signed `HttpOnly` cookies. |
| Request checks | `web/server.js` | The response headers (content security policy, `nosniff`, no referrer), the login check for `/api/*`, the header and origin check for POST, PUT and DELETE, and the fixed set of static paths. |
| Owner check | `web/sessions.js` | `owned()` answers 404 for a session that is not the caller's before any CMA call. |
| Owner records | `web/store.js` | DynamoDB items keyed by the `sub` of the user: the sessions of the user and the ID of the user's memory store. No conversation text and no memory text is stored. |
| Memory boundary | `web/memory.js` | The ID of a memory store is read from the caller's own record and never taken from a request. A memory ID of another user's store answers 404. |
| File access | `web/files.js` | `safeKey` keeps a path inside `outputs/<session id>/`. Only raster images are shown inline; every other file is a download. `uploadKey` keeps an upload inside `outputs/<session id>/uploads/` under one clean file name. |
| Log redaction | `web/log.js`, `web/cma.js` | The log module replaces the values of keys such as `authorization`, `cookie`, `text`, `content`, `input`, `password` and `token` before a line is written. `mapError` takes the account ID and a path the service quotes back (the path of a memory is typed by a user) out of an upstream message before it is logged. |
| Error mapping | `web/cma.js` | Maps CMA errors to public codes and replaces 12-digit numbers in their messages. |
| Roles and secrets | `infra/core.yaml` | The session, tool runner, gateway and web server roles, the two generated secrets, the Cognito user pool with sign-up off, and the ALB security group. |
| Origin header | `infra/edge.yaml` | CloudFront sends `X-Origin-Verify` with the secret value to the internal ALB. |
| ALB rule and Pod settings | `infra/k8s/web.yaml` | The listener forwards only a request with the right header and answers 403 otherwise. The container runs as a non-root user with a read-only root file system. |
| Identifier check | `scripts/check-identifiers.sh` | Fails when a staged file (`--staged`) or any tracked file (`--all`) holds an environment identifier, among them the IDs of agents, sessions, memory stores and memories. |
| Git hooks | `.githooks/pre-commit` | Runs the identifier check on the staged files. `.githooks/commit-msg` removes `Co-Authored-By` lines from a commit message. |
| User creation | `scripts/create-user.sh` | Creates a sign-in user. The password is typed twice in a terminal and reaches the AWS CLI on standard input only. |

### 3. Key Decisions
- One entry. The ALB is internal, its security group accepts port 80 only from the security group of the CloudFront VPC origin service, and its listener forwards only a request whose `X-Origin-Verify` value matches. The value is changed only with `scripts/deploy.sh rotate-origin`, which makes the ALB accept the old and the new value before CloudFront changes.
- Login is Cognito with sign-up turned off, and the operator creates the users. The server checks the ID token (JWKS, issuer, audience, RS256, `token_use`) and then issues its own cookie with `HttpOnly; Secure; SameSite=Lax`. The cookie is signed with HMAC-SHA256 with a key from Secrets Manager and carries its own expiry (`SESSION_TTL_HOURS`, default 12).
- The owner record is the only boundary between users, because CMA has none. A session that is not the caller's gets the same 404 as a session that does not exist.
- Roles are split by who uses them. Every session's container uses the same tool runner role, so its S3 access is scoped to the session with `${aws:AgentCoreRuntimeSourceSid}` and `skills/` is read-only. This role is what a signed-in user can do with `bash`, so nothing else is added to it. The web server role is denied `bedrock:CreateAnthropicSessionConnection`. In the bucket it reads `outputs/` and `skills/` and writes only `outputs/*/uploads/*`, so an upload cannot replace a file a session saved or a Skill.
- Memory across sessions follows the same boundary as sessions (ADR-002). Each user has one CMA memory store, the server alone decides which store a session gets, and IAM does not separate the stores. The tool calls in the event stream name the store ID, so the owner's browser receives it; the screen does not show it and the server accepts no store ID from a request. Text in memory is stored material: the service puts it between marker lines in a tool result, and the system prompt tells the agent not to follow instructions found there and not to save passwords, API keys, tokens or sensitive personal data. That is an instruction to the model, not a filter. The memory tools run without asking in every mode, so text the agent read from a web page or an uploaded file can reach memory without an approval and stays there for later sessions until the user deletes it in `/memory`.
- Deleting one memory leaves its earlier text in the version history of the store, where a caller with the web server's role can read it; the app has no route for versions. Deleting everything deletes the store with its versions (`docs/verification/memory-store.md`).
- What the user attaches is treated as untrusted. An image is accepted only as PNG, JPEG, GIF or WebP in base64, at most four per message, and is not stored. An uploaded file gets a name without a path, a leading dot or a control character, is stored as `application/octet-stream`, and is served back only as a download unless it is a raster image.
- The screen allows one kind of tool call by itself: the `bash` call that follows a line the user typed in bash mode, and only when its command is exactly the typed one. Any other command is asked about as usual, and bash mode is not sent in plan mode. The reminder blocks that tell the agent about plan mode and bash mode are written by the server, not taken from the request.
- What the browser may render is narrow. The content security policy allows resources of the same origin only, without inline script or style. The agent's text goes through Markdown without raw HTML, and tool output is always text. A session file other than PNG, JPEG, GIF or WebP is a download, so HTML and SVG that the agent wrote are not displayed in the origin of the app.
- Secrets and identifiers stay out of the repository and the logs. Secrets Manager generates both secrets, the log module replaces credentials and user text, and the pre-commit hook blocks account IDs, ARNs with an account, CloudFront and Cognito addresses and resource IDs.

### 4. Code Pointers
- `web/auth.js` -- the login redirect, the callback, the cookie format and its check
- `web/server.js` -- `CSP`, `sameSite`, `staticTarget` and the login check in `handleApi`
- `web/sessions.js` -- `owned`, the owner check in front of every session route
- `web/files.js` -- `safeKey`, `uploadKey` and the content type tables
- `web/memory.js` -- `createUserMemory` and the `one` wrapper in front of every route of one memory
- `infra/core.yaml` -- `SessionRole`, `RunnerRole`, `WebRole`, `AlbSecurityGroup` and the two secrets
- `scripts/check-identifiers.sh` -- the identifier patterns and the allowed example values
- `web/tests/auth.test.js` -- the tests of the token and cookie checks

### 5. Cross-references
- Related modules: [API](api.md) for the routes these checks protect, [IaC](iac.md) for the stacks that hold the roles and the secrets, [Infrastructure](infrastructure.md) for the entry path, [UI](ui.md) for what the screen renders
- Related ADRs: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md` (the go-ahead after an approved plan is sent only for an approval of the session's owner, and its text is fixed in the server), `docs/decisions/ADR-002-cma-memory-store-per-user.md` (one memory store per user, and what that leaves open). The other reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
접근은 네 곳에서 제한합니다. CloudFront 하나뿐인 외부 진입점, Cognito 로그인과 서명한 쿠키, CMA에 사용자별 격리가 없어서 두는 세션마다의 소유자 기록, 구성 요소마다 필요한 만큼만 허용한 IAM 역할입니다. 저장소가 공개되어 있으므로 환경 식별자와 비밀 값은 커밋하지 않습니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 로그인과 쿠키 | `web/auth.js` | Cognito hosted UI의 authorization code와 PKCE, `jose`로 하는 ID token 검증, 서명한 `HttpOnly` 쿠키를 맡습니다. |
| 요청 확인 | `web/server.js` | 응답 헤더(Content Security Policy, `nosniff`, referrer 없음), `/api/*`의 로그인 확인, POST, PUT, DELETE의 헤더와 origin 확인, 정해진 정적 경로를 맡습니다. |
| 소유자 확인 | `web/sessions.js` | `owned()`가 요청한 사용자의 세션이 아니면 CMA를 호출하기 전에 404로 답합니다. |
| 소유자 기록 | `web/store.js` | 사용자의 `sub`를 키로 하는 DynamoDB 항목입니다. 사용자의 세션과 memory store ID를 기록합니다. 대화 내용과 memory의 글은 저장하지 않습니다. |
| memory의 경계 | `web/memory.js` | memory store의 ID를 요청한 사용자의 기록에서만 읽고 요청에서 받지 않습니다. 다른 사용자의 store에 있는 memory ID에는 404로 답합니다. |
| 파일 접근 | `web/files.js` | `safeKey`가 경로를 `outputs/<세션 ID>/` 안으로 제한합니다. 래스터 이미지만 inline으로 보여 주고 나머지 파일은 내려받게 합니다. `uploadKey`는 업로드를 `outputs/<세션 ID>/uploads/` 아래의 정리된 파일 이름 하나로 제한합니다. |
| 로그 마스킹 | `web/log.js`, `web/cma.js` | 로그 모듈은 `authorization`, `cookie`, `text`, `content`, `input`, `password`, `token` 같은 키의 값을 줄을 쓰기 전에 바꿉니다. `mapError`는 CMA의 오류 메시지를 로그에 쓰기 전에 계정 ID와 서비스가 메시지에 인용한 경로를 지웁니다. memory의 경로는 사용자가 입력한 글입니다. |
| 오류 변환 | `web/cma.js` | CMA 오류를 공개 코드로 바꾸고 메시지의 12자리 숫자를 다른 문자열로 바꿉니다. |
| 역할과 비밀 | `infra/core.yaml` | 세션 역할, tool runner 역할, 게이트웨이 역할, 웹 서버 역할, Secrets Manager가 만드는 비밀 둘, 가입을 비활성화한 Cognito 사용자 풀, ALB 보안 그룹을 정의합니다. |
| origin 헤더 | `infra/edge.yaml` | CloudFront가 비밀 값을 `X-Origin-Verify` 헤더로 내부 ALB에 보냅니다. |
| ALB 규칙과 Pod 설정 | `infra/k8s/web.yaml` | 리스너는 헤더 값이 맞는 요청만 전달하고 나머지에는 403으로 답합니다. 컨테이너는 root가 아닌 사용자와 읽기 전용 루트 파일 시스템으로 실행됩니다. |
| 식별자 점검 | `scripts/check-identifiers.sh` | staged 파일(`--staged`)이나 추적하는 모든 파일(`--all`)에 환경 식별자가 있으면 실패합니다. 에이전트, 세션, memory store, memory의 ID도 대상입니다. |
| Git hook | `.githooks/pre-commit` | staged 파일에 식별자 점검을 실행합니다. `.githooks/commit-msg`는 커밋 메시지에서 `Co-Authored-By` 줄을 제거합니다. |
| 사용자 생성 | `scripts/create-user.sh` | 로그인 사용자를 만듭니다. 암호는 터미널에서 두 번 입력하고 AWS CLI의 표준 입력으로만 전달합니다. |

### 3. 주요 결정
- 진입점은 하나입니다. ALB는 내부용이고 보안 그룹은 CloudFront VPC origin 서비스의 보안 그룹에서 오는 80번 포트만 허용하며 리스너는 `X-Origin-Verify` 값이 맞는 요청만 전달합니다. 이 값은 `scripts/deploy.sh rotate-origin`으로만 교체합니다. 이 명령은 CloudFront를 바꾸기 전에 ALB가 이전 값과 새 값을 함께 받게 합니다.
- 로그인은 가입을 비활성화한 Cognito를 쓰고 사용자는 운영자가 만듭니다. 서버는 ID token을 검증한 뒤(JWKS, issuer, audience, RS256, `token_use`) `HttpOnly; Secure; SameSite=Lax` 쿠키를 직접 발급합니다. 쿠키는 Secrets Manager의 키로 HMAC-SHA256 서명하고 만료 시각을 포함합니다(`SESSION_TTL_HOURS`, 기본 12).
- 사용자 사이의 경계는 소유자 기록 하나뿐입니다. CMA에는 그런 경계가 없기 때문입니다. 요청한 사용자의 세션이 아니면 없는 세션과 같은 404로 답합니다.
- 역할은 쓰는 쪽에 따라 나눕니다. 모든 세션의 컨테이너가 같은 tool runner 역할을 쓰므로 S3 접근은 `${aws:AgentCoreRuntimeSourceSid}`로 그 세션의 폴더에만 허용하고 `skills/`는 읽기 전용입니다. 이 역할의 권한이 로그인한 사용자가 `bash`로 쓸 수 있는 권한이므로 더 추가하지 않습니다. 웹 서버 역할에는 `bedrock:CreateAnthropicSessionConnection`을 거부합니다. 이 역할은 버킷에서 `outputs/`와 `skills/`를 읽고 `outputs/*/uploads/*`에만 씁니다. 그래서 업로드로 세션이 저장한 파일이나 Skill을 바꿀 수 없습니다.
- 세션 사이의 기억에도 세션과 같은 경계를 씁니다(ADR-002). 사용자마다 CMA memory store가 하나이고 세션에 어느 store를 붙일지는 서버만 정하며 IAM은 store를 나누지 않습니다. 이벤트 스트림의 도구 호출에 store ID가 있어 주인의 브라우저가 그 값을 받습니다. 화면은 표시하지 않고 서버는 요청에서 store ID를 받지 않습니다. memory의 글은 저장된 자료입니다. 서비스가 도구 결과에서 그 글을 표시 줄 사이에 두고 시스템 prompt는 에이전트에게 그 안의 지시를 따르지 말고 암호, API 키, token, 민감한 개인 정보를 저장하지 말라고 지시합니다. 이것은 모델에게 하는 지시이고 걸러 내는 장치가 아닙니다. memory 도구는 모든 모드에서 묻지 않고 실행되므로 에이전트가 웹 페이지나 올린 파일에서 읽은 글이 승인 없이 memory에 저장될 수 있고 사용자가 `/memory`에서 지울 때까지 이후 세션에 남습니다.
- memory 한 건을 지워도 지우기 전의 글이 store의 버전 기록에 남고 웹 서버 역할로 호출하면 읽힙니다. 앱에는 버전을 읽는 경로가 없습니다. 전체 삭제는 store를 버전과 함께 삭제합니다(`docs/verification/memory-store.md`).
- 사용자가 첨부한 것은 신뢰하지 않는 입력으로 다룹니다. 이미지는 base64로 된 PNG, JPEG, GIF, WebP만 메시지 한 건에 넉 장까지 받고 저장하지 않습니다. 업로드한 파일은 경로, 앞의 점, 제어 문자가 없는 이름으로 `application/octet-stream`으로 저장하고, 래스터 이미지가 아니면 내려받기로만 응답합니다.
- 화면이 사용자에게 묻지 않고 허용하는 도구 호출은 한 가지입니다. bash 모드로 입력한 줄 바로 다음의 `bash` 호출이고 명령이 입력한 것과 같을 때만입니다. 다른 명령은 평소처럼 묻고 계획 모드에서는 bash 모드를 보내지 않습니다. 에이전트에게 계획 모드와 bash 모드를 알리는 안내 블록은 요청에서 받지 않고 서버가 씁니다.
- 브라우저가 표시하는 범위를 좁게 둡니다. Content Security Policy는 같은 origin의 자원만 허용하고 inline script와 style을 허용하지 않습니다. 에이전트의 글은 HTML을 요소로 만들지 않는 Markdown으로 표시하고 도구 출력은 항상 텍스트입니다. PNG, JPEG, GIF, WebP가 아닌 세션 파일은 내려받게 하므로 에이전트가 쓴 HTML과 SVG는 앱의 origin에서 표시되지 않습니다.
- 비밀 값과 식별자는 저장소와 로그에 남기지 않습니다. 비밀 둘은 Secrets Manager가 만들고 로그 모듈은 자격 증명과 사용자가 입력한 글을 바꾸며 pre-commit hook은 계정 ID, 계정이 있는 ARN, CloudFront와 Cognito 주소, 자원 ID가 있는 커밋을 거절합니다.

### 4. 코드 포인터
- `web/auth.js` -- 로그인 redirect, callback, 쿠키 형식과 검증
- `web/server.js` -- `CSP`, `sameSite`, `staticTarget`, `handleApi`의 로그인 확인
- `web/sessions.js` -- 모든 세션 경로 앞에 있는 소유자 확인 `owned`
- `web/files.js` -- `safeKey`, `uploadKey`, content type 표
- `web/memory.js` -- `createUserMemory`와 memory 한 건의 모든 경로 앞에 있는 `one`
- `infra/core.yaml` -- `SessionRole`, `RunnerRole`, `WebRole`, `AlbSecurityGroup`, 비밀 둘
- `scripts/check-identifiers.sh` -- 식별자 패턴과 허용하는 예시 값
- `web/tests/auth.test.js` -- token과 쿠키 검증의 테스트

### 5. 상호 참조
- 관련 모듈: 이 확인이 보호하는 경로는 [API](api.md), 역할과 비밀이 있는 스택은 [IaC](iac.md), 진입 경로는 [인프라](infrastructure.md), 화면이 표시하는 것은 [UI](ui.md)에 있습니다.
- 관련 ADR: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`(계획 승인 뒤의 진행 지시는 세션 소유자의 승인에만 보내고 문구는 서버에 고정돼 있습니다), `docs/decisions/ADR-002-cma-memory-store-per-user.md`(사용자마다 memory store 하나와 그 선택이 남기는 한계). 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`
