# API Reference

CMA Desk의 웹 서버가 응답하는 경로다. 경로는 `web/server.js`와 `web/sessions.js`가 정하고 화면(`web/ui/api.js`)이 호출한다. 같은 origin의 화면이 쓰는 API이며 경로에 버전 접두사는 없다.

## Base URL

배포된 환경의 주소는 그 배포의 CloudFront 주소다. 이 주소는 환경 식별자이므로 저장소에 기록하지 않는다.

로컬 샘플 모드의 주소는 `http://127.0.0.1:8080`이다(`.env.example`의 `HOST`와 `PORT`). 샘플 모드는 AWS를 호출하지 않고 `web/sample-events.json`의 이벤트를 재생한다.

```bash
cd web && npm run build && node --env-file=../.env index.js
```

## Authentication

- `/api/*`는 세션 쿠키 `cmad_session`이 있어야 한다. 쿠키가 없거나 유효하지 않으면 `401`과 `{"error":"unauthorized"}`로 답한다.
- 쿠키는 로그인으로 받는다. 브라우저가 `GET /auth/login`으로 Cognito hosted UI에 갔다가 `GET /auth/callback`으로 돌아오면 서버가 ID token을 검증하고 쿠키를 발급한다. 쿠키 속성은 `HttpOnly; Secure; SameSite=Lax; Path=/`이고 유효 시간은 `SESSION_TTL_HOURS`(기본 12시간)다.
- `POST`와 `DELETE` 요청에는 `X-CMA-Desk: 1` 헤더가 있어야 한다. 브라우저가 `Origin`을 보내면 그 값이 서버의 `PUBLIC_BASE_URL`과 같아야 한다. 맞지 않으면 `403`과 `{"error":"forbidden"}`으로 답한다.
- `/api/sessions/:id`로 시작하는 경로는 로그인한 사용자가 그 세션의 소유자인지 먼저 확인한다. 세션이 없거나 그 사용자의 세션이 아니면 `404`와 `{"error":"not_found"}`로 답한다.
- `/healthz`, `/auth/login`, `/auth/callback`, 정적 파일은 로그인 없이 응답한다.
- 로컬 개발 모드(`AUTH_MODE=dev`)에서는 로그인 없이 모든 요청을 사용자 `dev`의 요청으로 처리하고 `Origin`이 `localhost`나 `127.0.0.1`이어도 받는다. 이 모드는 `HOST=127.0.0.1`일 때만 허용된다.

## Endpoints

공통 규칙은 다음과 같다.

- `POST` 요청의 본문은 JSON 객체이고 256 KiB를 넘을 수 없다. 본문이 없으면 빈 객체로 읽는다. 객체가 아니거나 크기를 넘으면 `400`과 `{"error":"invalid_request"}`로 답한다.
- JSON 응답의 형식은 `application/json; charset=utf-8`이다. `/api/*`와 `/auth/*`의 응답에는 `Cache-Control: no-store`가 있다.
- 오류 응답의 본문은 `{"error":"<코드>"}` 하나다. 코드는 [Error Codes](#error-codes)에 있다.
- 등록되지 않은 `/api/*` 경로와 메서드는 `404`와 `{"error":"not_found"}`로 답한다.

### Health

#### Check Health
```http
GET /healthz
```

로그인 없이 응답한다. `HEAD`도 받는다. Kubernetes의 probe와 배포 확인 스크립트가 쓴다.

**Response** `200 OK`

본문은 텍스트 `ok`다.

### Login

#### Start Login
```http
GET /auth/login
```

**Response** `302 Found`

`Location`은 Cognito hosted UI의 로그인 주소다. 로그인 시도를 확인하는 10분짜리 쿠키 `cmad_login`을 함께 설정한다. 개발 모드에서는 `/`로 보낸다.

#### Finish Login
```http
GET /auth/callback
```

Cognito가 로그인 뒤에 브라우저를 돌려보내는 주소다.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `code` | string | Yes | Cognito가 준 authorization code |
| `state` | string | Yes | 로그인을 시작할 때 서버가 만든 값. `cmad_login` 쿠키의 값과 같아야 한다 |

**Response** `302 Found`

`Location`은 `/`이고 세션 쿠키 `cmad_session`을 설정한다. 확인에 실패하면 `400 Bad Request`와 다시 로그인하는 링크가 있는 HTML 페이지로 답하고 `cmad_login` 쿠키를 지운다.

#### Log Out
```http
POST /auth/logout
```

`X-CMA-Desk: 1` 헤더가 있어야 한다. 세션 쿠키를 지운다.

**Response** `200 OK`

```json
{ "location": "<로그아웃 뒤에 이동할 주소>" }
```

`location`은 Cognito의 로그아웃 주소이고 개발 모드에서는 `/`다. 화면이 이 주소로 이동한다.

그 밖의 `/auth/*` 경로는 `404`와 텍스트 `not found`로 답한다.

### Account and Configuration

#### Get Current User
```http
GET /api/me
```

**Response** `200 OK`

```json
{ "sub": "<사용자 sub>", "username": "<사용자 이름>" }
```

#### Get Configuration
```http
GET /api/config
```

화면이 고를 수 있는 모델과 권한 모드, MCP 서버 이름, 리전을 준다. `models`와 `modes`는 서버 설정(`ALLOWED_MODELS`, `ALLOWED_MODES`)으로 줄일 수 있다.

**Response** `200 OK`

```json
{
  "models": [
    { "key": "opus", "label": "Opus 5.5", "default": false },
    { "key": "sonnet", "label": "Sonnet 5.5", "default": true },
    { "key": "haiku", "label": "Haiku 5.5", "default": false }
  ],
  "modes": ["ask", "auto", "bypass"],
  "askable": ["bash", "write", "edit", "mcp:web"],
  "mcp": [{ "name": "seoul" }, { "name": "web" }],
  "regions": { "app": "ap-northeast-2", "webSearch": "ap-northeast-1" }
}
```

`askable`은 권한 확인에서 "다시 묻지 않기"로 지정할 수 있는 도구다. `mcp:web`은 `web` MCP 서버의 모든 도구를 뜻한다.

### Sessions

아래 경로의 `:id`는 세션을 만들 때 받은 세션 ID다.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | 세션 ID. 로그인한 사용자의 세션이 아니면 `404`로 답한다 |

#### List Sessions
```http
GET /api/sessions
```

로그인한 사용자의 세션을 최근에 만든 순서로 준다.

**Response** `200 OK`

```json
{
  "sessions": [
    { "id": "<세션 ID>", "title": "New session", "model": "sonnet", "mode": "ask", "createdAt": "2026-12-10T03:00:00.000Z" }
  ]
}
```

#### Create Session
```http
POST /api/sessions
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `model` | string | Yes | 모델 키. `GET /api/config`의 `models`에 있는 `key` 중 하나 |
| `mode` | string | Yes | 권한 모드. `GET /api/config`의 `modes` 중 하나 |
| `title` | string | No | 세션 제목. 없으면 `New session`이고 200자까지만 쓴다 |

**Response** `201 Created`

```json
{ "id": "<세션 ID>", "model": "sonnet", "mode": "ask", "title": "New session" }
```

값이 맞지 않으면 `400 invalid_request`, 하루 한도를 넘으면 `429 daily_limit`로 답한다.

#### Get Session
```http
GET /api/sessions/:id
```

**Response** `200 OK`

```json
{ "id": "<세션 ID>", "title": "New session", "model": "sonnet", "mode": "ask", "allowTools": [], "status": "idle" }
```

`allowTools`는 이 세션에서 다시 묻지 않기로 한 도구다. `status`는 CMA가 주는 세션 상태이고 CMA의 세션 정보 중 이 값만 응답한다.

#### Change Permission Mode
```http
POST /api/sessions/:id/mode
```

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `mode` | string | Yes | 새 권한 모드. `GET /api/config`의 `modes` 중 하나 |

**Response** `200 OK`

```json
{ "mode": "auto" }
```

세션이 실행 중이면 `409 session_running`으로 답한다.

#### Delete Session
```http
DELETE /api/sessions/:id
```

CMA의 세션과 소유자 기록을 지운다. 실행 중인 세션은 먼저 중단한다.

**Response** `204 No Content`

### Events

#### List Events
```http
GET /api/sessions/:id/events
```

세션의 이벤트 전체를 오래된 것부터 준다. 각 이벤트는 CMA가 준 객체에서 `sent_by` 필드만 뺀 것이다. 서버는 CMA에서 100개씩 최대 200번 읽는다.

**Response** `200 OK`

```json
{ "events": [ { "type": "user.message" }, { "type": "agent.message" } ] }
```

이벤트의 필드는 CMA가 정한다. 화면이 읽는 이벤트 종류는 `web/ui/state.js`에 있다. `user.message`, `user.interrupt`, `user.tool_confirmation`, `user.tool_result`, `agent.message`, `agent.thinking`, `agent.tool_use`, `agent.tool_result`, `agent.mcp_tool_use`, `agent.mcp_tool_result`, `session.status_running`, `session.status_idle`, `session.status_terminated`, `session.thread_status_running`, `session.thread_status_idle`, `session.usage`, `session.error`, `span.model_request_start`, `span.model_request_end`다.

#### Stream Events
```http
GET /api/sessions/:id/stream
```

지금부터 일어나는 이벤트를 SSE로 준다. CMA는 지난 이벤트를 다시 보내지 않으므로 화면은 `ready`를 받은 뒤 `GET /api/sessions/:id/events`로 지난 이벤트를 읽는다.

**Response** `200 OK`

응답 헤더는 `Content-Type: text/event-stream`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`다.

```text
: connected

event: ready
data: {}

event: message
data: {"type":"agent.message"}

: keepalive

event: end
data: {"reason":"done"}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `: connected` | comment | Yes | 응답을 시작하면서 한 번 보낸다 |
| `ready` | event | Yes | CMA 스트림이 열리면 한 번 보낸다. `data`는 `{}`다 |
| `message` | event | No | 이벤트마다 하나씩 보낸다. `data`는 `sent_by`를 뺀 CMA 이벤트다. `agent.message`는 부분 텍스트도 온다 |
| `: keepalive` | comment | No | 10초마다 보낸다 |
| `end` | event | Yes | 스트림이 끝날 때 보낸다. `data`는 `{"reason":"done"}` 또는 `{"reason":"error","code":"<오류 코드>"}`다. 서버가 종료할 때는 `{}`다 |

`end` 뒤에 서버가 응답을 닫는다. 화면은 스트림을 다시 열고 이벤트 목록을 다시 읽는다.

### Messages and Permissions

#### Send Message
```http
POST /api/sessions/:id/messages
```

사용자의 메시지를 `user.message` 이벤트로 CMA에 보낸다. 답은 스트림으로 온다. 제목이 `New session`이면 이 메시지의 앞 60자를 제목으로 설정한다.

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `text` | string | Yes | 메시지. 공백만 있으면 안 되고 100,000자를 넘을 수 없다 |

**Response** `202 Accepted`

```json
{}
```

#### Answer Permission Question
```http
POST /api/sessions/:id/confirm
```

허용을 기다리는 도구 호출에 답한다. 서버가 `user.tool_confirmation` 이벤트로 CMA에 보낸다.

**Request Body**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `toolUseId` | string | Yes | 답할 도구 호출 이벤트의 ID. 200자까지 |
| `result` | string | Yes | `allow` 또는 `deny` |
| `denyMessage` | string | No | 거절하는 이유. 2,000자까지이고 `result`가 `deny`일 때만 CMA에 보낸다 |
| `remember` | string | No | 이 세션에서 다시 묻지 않을 도구. `result`가 `allow`일 때만 쓸 수 있고 `GET /api/config`의 `askable` 중 하나여야 한다 |

**Response** `202 Accepted`

```json
{}
```

`remember`로 지정한 도구는 다음 메시지를 보내기 전에 세션의 도구 정책에 적용된다.

#### Interrupt
```http
POST /api/sessions/:id/interrupt
```

실행 중인 턴을 중단하는 `user.interrupt` 이벤트를 CMA에 보낸다. 본문은 없어도 된다.

**Response** `202 Accepted`

```json
{}
```

### Files

#### List Files
```http
GET /api/sessions/:id/files
```

에이전트가 세션의 출력 폴더(`/mnt/outputs`)에 저장한 파일을 준다. 1,000개까지 준다.

**Response** `200 OK`

```json
{ "files": [ { "name": "chart.png", "size": 48213, "modified": "2026-12-10T03:05:00.000Z" } ] }
```

`name`은 출력 폴더 안의 경로다. S3 호출이 실패하면 `502 upstream_error`로 답한다.

#### Get File
```http
GET /api/sessions/:id/files/*
```

`*`는 목록의 `name`이다. 경로의 각 부분을 URL 인코딩한다.

**Response** `200 OK`

본문은 파일의 내용이다. `Content-Type`과 `Content-Disposition`이 있고 크기를 알면 `Content-Length`도 있다. `png`, `jpg`, `jpeg`, `gif`, `webp` 파일만 `inline`으로 주고 나머지는 `attachment`로 준다.

경로가 안전하지 않으면 `400 invalid_request`, 파일이 없으면 `404 not_found`, S3 호출이 실패하면 `502 upstream_error`로 답한다. 길이가 500자를 넘거나 `/`로 시작하거나 `\`, 제어 문자, 빈 부분, `.`, `..`이 있는 경로는 안전하지 않은 경로다.

### Skills

#### List Skills
```http
GET /api/skills
```

S3의 `skills/` 아래 폴더마다 `SKILL.md` 첫머리의 `name`과 `description`을 준다. 목록은 60초 동안 캐시한다.

**Response** `200 OK`

```json
{ "skills": [ { "name": "seoul-chart", "description": "<SKILL.md의 description>" } ] }
```

S3 호출이 실패하면 `502 upstream_error`로 답한다.

### Static Files

화면의 파일이다. 로그인 없이 `GET`과 `HEAD`에 응답하고 `ETag`가 같으면 `304`로 답한다. 목록에 없는 경로는 `404`와 텍스트 `not found`로 답한다.

| Path | `Cache-Control` | Description |
|------|-----------------|-------------|
| `/` | `no-cache` | 화면의 `index.html` |
| `/sw.js` | `no-cache` | service worker |
| `/manifest.webmanifest` | `no-cache` | PWA manifest |
| `/assets/*` | `public, max-age=31536000, immutable` | 이름에 내용 해시가 있는 스크립트, 스타일시트, 글꼴 |
| `/icons/*` | `public, max-age=86400` | 아이콘 |

## Error Codes

오류 응답은 HTTP 상태 코드와 본문의 `error` 값으로 구분한다(`web/server.js`의 `ERROR_STATUS`).

| Code | `error` | Description |
|------|---------|-------------|
| 400 | `invalid_request` | 본문이 JSON 객체가 아니거나 256 KiB를 넘는다. 필드 값이 규칙에 맞지 않는다. CMA가 요청을 400이나 413으로 거절했다 |
| 401 | `unauthorized` | 세션 쿠키가 없거나 유효하지 않다 |
| 403 | `forbidden` | `POST`, `DELETE` 요청에 `X-CMA-Desk: 1`이 없거나 `Origin`이 앱의 origin과 다르다 |
| 404 | `not_found` | 경로가 없다. 세션이 없거나 로그인한 사용자의 세션이 아니다. 파일이 없다 |
| 409 | `session_running` | 세션이 실행 중이라 권한 모드를 바꿀 수 없다 |
| 429 | `daily_limit` | 하루에 만들 수 있는 세션 수를 넘었다 |
| 429 | `rate_limited` | CMA가 429나 529로 답했다 |
| 502 | `upstream_error` | CMA나 S3 호출이 실패했다. CMA의 401과 403도 이 코드로 답한다 |
| 500 | `internal_error` | 서버가 처리하지 못한 오류다 |

## Rate Limits

- 새 세션은 사용자마다 하루에 `SESSION_DAILY_LIMIT`개(기본 30)까지 만들 수 있다. 날짜는 한국 시간 기준이다. 한도를 넘으면 `POST /api/sessions`가 `429 daily_limit`로 답한다. 수는 CMA에 세션을 만들기 전에 세고 CMA 호출이 실패해도 되돌리지 않는다.
- CMA가 429나 529로 답하면 서버는 `429 rate_limited`로 답한다. 서버는 세션 생성과 이벤트 전송을 재시도하지 않는다.
- 서버에 요청 수를 제한하는 다른 장치는 없다. 크기 한도는 요청 본문 256 KiB, 메시지 100,000자다.
