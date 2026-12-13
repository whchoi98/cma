# 아키텍처

CMA Desk는 Claude Managed Agents for Amazon Bedrock(이하 CMA) 에이전트를 터미널 모양의 웹 화면으로 쓰게 하는 데모 앱이다. 웹 검색 게이트웨이만 도쿄(`ap-northeast-1`)에 있고 나머지 자원은 모두 서울(`ap-northeast-2`)에 있다. 설계의 배경과 선택 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있고 이 문서는 만들어진 구성을 설명한다.

## 구성

```mermaid
flowchart LR
  U["브라우저 (PWA)"] --> CF["CloudFront"]
  CF -->|"VPC origin, HTTP 80<br/>X-Origin-Verify 헤더"| ALB["내부 ALB<br/>private subnet 4개 영역"]
  ALB --> POD["cma-desk-web Pod 2개<br/>icn-eks-01, private subnet"]
  POD -->|"SigV4, Pod Identity"| CMA["CMA API<br/>bedrock.ap-northeast-2"]
  POD --> DDB["DynamoDB<br/>세션과 memory store의 소유자"]
  POD --> S3["S3<br/>skills/, outputs/"]
  POD --> COG["Cognito 사용자 풀"]
  CMA -->|"global 추론 프로파일"| M["Opus 5.5, Sonnet 5.5, Haiku 5.5"]
  CMA -->|"memory 도구"| MEM["CMA memory store<br/>사용자마다 하나"]
  CMA -->|"내장 도구 호출"| RUN["AgentCore Runtime V2<br/>cma_desk_runner"]
  CMA -->|"InvokeGateway"| GW["AgentCore Gateway (서울)<br/>cma-desk-seoul"]
  GW --> MCP["seoul_opendata_mcp<br/>기존 런타임"]
  CMA -->|"InvokeGateway"| GWT["AgentCore Gateway (도쿄)<br/>cma-desk-web-search"]
  GWT --> WS["Web Search Tool connector"]
  RUN --> S3
```

| 구성 요소 | 하는 일 | 정의한 곳 |
| --- | --- | --- |
| CloudFront 배포 | 유일한 외부 진입점이다. `/assets/*`와 `/icons/*`만 캐시하고 나머지는 캐시하지 않는다. | `infra/edge.yaml` |
| VPC origin과 내부 ALB | ALB는 `icn-eks-01` VPC의 private subnet에 있다. 보안 그룹은 CloudFront VPC origin 서비스의 보안 그룹에서 오는 80번 포트만 허용한다. 리스너는 `X-Origin-Verify` 헤더가 맞는 요청만 Pod로 보내고 나머지는 403으로 답한다. | `infra/edge.yaml`, `infra/k8s/web.yaml`, 보안 그룹은 `infra/core.yaml` |
| `cma-desk-web` Pod | Node.js 웹 서버다. 화면 제공, 로그인 확인, CMA API 호출, 이벤트 스트림의 SSE 전달을 한다. 네임스페이스 `cma-desk`에 복제 2개가 서로 다른 영역에서 실행된다. | `web/`, `infra/k8s/web.yaml` |
| CMA 에이전트 `cma-desk` | 시스템 프롬프트, 내장 도구, MCP 서버 둘, memory 도구, 화면이 답하는 도구 셋(`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`), Skills 폴더를 정의한다. ID는 SSM 파라미터 `/cma-desk/agent-id`에 있다. | `agent/`, `web/tools.js`, `web/modes.js` |
| CMA memory store `cma-desk-memory` | 사용자마다 하나다. 에이전트가 세션 사이에 기억할 글을 경로 아래에 저장한다. 웹 서버가 처음 필요할 때 만들고 그 사용자의 세션마다 붙인다. 스택에 없는 CMA 자원이다. | `web/memory.js`, `web/cma.js` |
| AgentCore Runtime `cma_desk_runner` | 플랫폼 버전 V2. 세션마다 tool runner 컨테이너 하나를 실행해 `bash`, `read`, `write` 같은 내장 도구를 처리한다. 유휴 시간은 900초다. | `infra/core.yaml`, `runner/` |
| AgentCore Gateway `cma-desk-seoul` | authorizer `AWS_IAM`. 대상 `seoul`이 기존 Seoul MCP 런타임을 호출한다. | `infra/core.yaml` |
| AgentCore Gateway `cma-desk-web-search` | 도쿄에 있다. authorizer `AWS_IAM`. 대상 `web`은 Web Search Tool connector다. | `infra/web-search.yaml` |
| S3 버킷 | `skills/`는 Skill 폴더, `outputs/<세션 ID>/`는 세션 산출물이다. 사용자가 올린 파일은 `outputs/<세션 ID>/uploads/`에 저장된다. `outputs/`는 7일 뒤 만료된다. | `infra/core.yaml` |
| DynamoDB 테이블 | 사용자와 세션 ID의 대응, 제목, 모델, 권한 모드, 사용자의 memory store ID를 저장한다. 대화 내용과 memory의 글은 저장하지 않는다. | `infra/core.yaml` |
| Cognito 사용자 풀 | 가입을 끈 사용자 풀과 공개 클라이언트(authorization code와 PKCE)다. | `infra/core.yaml` |

기존 자원인 `icn-eks-01` 클러스터와 `seoul_opendata_mcp` 런타임은 변경하지 않는다. 클러스터에는 네임스페이스 `cma-desk`와 그 안의 자원만 추가했다.

## 요청 한 번의 흐름

사용자가 메시지를 보내고 답을 받기까지의 순서다.

1. 브라우저는 CloudFront 주소로 요청한다. CloudFront는 VPC origin의 네트워크 인터페이스로 내부 ALB에 HTTP 요청을 보내고 `X-Origin-Verify` 헤더를 붙인다.
2. ALB 리스너는 헤더 값이 맞는 요청만 Pod로 전달한다. 헤더가 없거나 값이 다르면 403으로 답한다.
3. 웹 서버는 세션 쿠키로 로그인을 확인한다. `/api/sessions/:id`로 시작하는 경로는 DynamoDB에서 로그인 사용자가 그 세션의 소유자인지 먼저 확인한다. CMA에는 사용자별 격리가 없으므로 이 확인이 유일한 경계다. 소유자가 아니면 404로 답한다.
4. 화면은 스트림(`GET /api/sessions/:id/stream`)을 먼저 열고 메시지(`POST /api/sessions/:id/messages`)를 보낸다. 웹 서버는 Pod Identity의 역할로 서명해 CMA에 `user.message` 이벤트를 보내고 CMA의 이벤트 스트림을 SSE로 전달한다.
5. CMA는 세션의 모델(global 추론 프로파일)로 추론한다. 모델이 내장 도구를 호출하면 CMA가 AgentCore Runtime의 tool runner 컨테이너에서 실행한다. MCP 도구를 호출하면 CMA가 세션 역할로 게이트웨이를 호출한다(`seoul___<도구>`는 서울 게이트웨이, `web___WebSearch`는 도쿄 게이트웨이).
6. 권한 확인이 필요한 도구 호출이면 CMA는 세션을 멈추고 기다린다. 화면이 권한 확인 상자를 보여 주고 사용자의 선택을 웹 서버가 `user.tool_confirmation` 이벤트로 보낸다.
7. tool runner는 `/mnt/skills`(S3 `skills/`, 읽기 전용)의 Skill을 읽고 `/mnt/outputs`(S3 `outputs/<세션 ID>/`)에 산출물을 쓴다. 화면의 Files 영역은 웹 서버를 거쳐 이 폴더의 목록과 파일을 가져온다.
8. 모델이 화면이 답하는 도구를 호출하면 CMA는 세션을 멈추고 결과를 기다린다. 화면이 답을 만들고 웹 서버가 `user.custom_tool_result` 이벤트로 보낸다("화면이 답하는 도구" 참고).

사용자가 붙인 이미지는 메시지와 같은 요청으로 가고 웹 서버가 `user.message`의 이미지 블록으로 보낸다. 이미지는 S3에 저장되지 않는다. 그 밖의 파일은 웹 서버가 S3 `outputs/<세션 ID>/uploads/`에 저장하고(`PUT /api/sessions/:id/uploads/:name`) 화면이 그 경로(`/mnt/outputs/uploads/<이름>`)를 프롬프트에 적는다.

세션을 만들 때 웹 서버는 로그인한 사용자의 memory store를 세션의 자원으로 붙인다. 에이전트가 memory 도구를 호출하면 CMA가 그 store에서 직접 실행하고 tool runner는 거치지 않는다("세션 사이의 기억" 참고).

스트림에는 10초마다 주석 줄이 흐른다. CloudFront의 origin 응답 대기는 60초, ALB의 유휴 시간은 120초다. 스트림이 끊기면 화면이 이벤트 목록(`GET /api/sessions/:id/events`)으로 빠진 부분을 채우고 다시 연다.

## 역할과 권한

| 역할 | 누가 쓰는지 | 권한 |
| --- | --- | --- |
| 웹 서버 역할 | `cma-desk-web` Pod(Pod Identity) | CMA 작업(세션, 이벤트, memory store와 그 안의 memory), 이 런타임과 세 추론 프로파일과 `outputs/` 폴더를 쓰는 세션 생성, 두 게이트웨이를 쓰는 세션 생성과 갱신, DynamoDB 테이블, S3 `outputs/`와 `skills/`의 목록과 읽기, S3 `outputs/<세션 ID>/uploads/`에 쓰기, SSM 파라미터 읽기, 쿠키 키 읽기. `CreateAnthropicSessionConnection`은 거부한다. |
| 세션 역할 | Bedrock 서비스가 세션마다 맡는다 | 세 추론 프로파일의 모델 호출, 이 런타임의 `InvokeAgentRuntime`, `StopRuntimeSession`, `GetAgentRuntime`, 두 게이트웨이의 `InvokeGateway`. 태그 `ManagedAgentsExecutionRole=enabled`가 있어야 한다. |
| tool runner 역할 | 런타임 컨테이너 | ECR pull, 로그 쓰기, 세션 연결, 워크로드 접근 token 발급(`GetWorkloadAccessToken`), 자기 세션의 `outputs/<세션 ID>/` 읽기와 쓰기, `skills/` 읽기. 이 권한이 로그인한 사용자가 `bash`로 쓸 수 있는 권한이므로 더 추가하지 않는다. |
| 서울 게이트웨이 역할 | 게이트웨이 `cma-desk-seoul` | Seoul MCP 런타임의 `InvokeAgentRuntime` |
| 도쿄 게이트웨이 역할 | 게이트웨이 `cma-desk-web-search` | Web Search Tool connector가 요구하는 서비스 역할 권한 |

비밀 값은 두 개이고 Secrets Manager가 만든다. origin 확인 헤더 값은 CloudFront의 origin 설정, ALB 리스너 규칙, 그 규칙을 만드는 Ingress의 annotation(`last-applied-configuration` 포함)에 있다. 네임스페이스 `cma-desk`의 Ingress를 읽을 권한이 있으면 이 값을 읽는다. 쿠키 서명 키는 웹 서버가 시작할 때 읽는다. 두 값 모두 저장소, 스택 출력, 로그에 남지 않는다.

origin 확인 값은 `scripts/deploy.sh rotate-origin`으로 교체한다. 교체하는 동안 ALB가 새 값과 이전 값을 함께 받고 ALB 규칙이 두 값을 받는 것을 확인한 뒤에 CloudFront를 바꾼다(`docs/runbook.md`).

로그인은 Cognito hosted UI를 쓴다. 웹 서버가 ID token을 검증한 뒤 `HttpOnly`, `Secure`, `SameSite=Lax` 쿠키를 발급한다. 사용자는 `scripts/create-user.sh`로 만들고 가입은 꺼져 있다.

## 서울 밖에서 처리되는 것

- 모델 추론: 세 모델 모두 `global.` 추론 프로파일을 쓰므로 요청이 서울이 아닌 상용 리전에서 처리될 수 있다.
- 웹 검색: AgentCore Web Search는 서울에서 제공되지 않아 도쿄 게이트웨이를 쓴다. 검색어가 도쿄 리전으로 전달된다.

화면의 `/status`와 보조 창이 이 두 가지를 보여 준다. 기본 권한 모드(ask permissions)에서는 웹 검색을 처음 쓸 때 확인을 받는다.

## 권한 모드

| 화면 이름 | `bash`, `write`, `edit` | `read`, `glob`, `grep` | Seoul MCP 도구 | 웹 검색 |
| --- | --- | --- | --- | --- |
| ask permissions(기본) | 물어봄 | 허용 | 허용 | 물어봄 |
| auto mode | CMA가 판단 | 허용 | 허용 | 허용 |
| plan mode | 꺼짐 | 허용 | 허용 | 물어봄 |
| bypass permissions | 허용 | 허용 | 허용 | 허용 |

memory 도구는 네 모드 모두에서 허용이다. CMA가 이 도구에 `auto` 정책을 받지 않고 읽을 때마다 물으면 에이전트가 사용자를 알기 전에 턴이 멈추기 때문이다. plan mode에서도 memory에 쓴다.

권한 확인 상자의 2번을 고르면 그 도구는 그 세션에서 다시 묻지 않는다. 웹 서버가 세션의 `tools`를 갱신해 적용한다. 세션이 실행 중일 때는 모드를 바꿀 수 없다.

plan mode에서는 세션의 `bash`, `write`, `edit` 도구가 꺼져 있다. 웹 서버는 이 모드에서 보내는 메시지마다 `<system-reminder>` 안내 블록을 붙여 에이전트에게 계획 모드임을 알린다. 에이전트가 `ExitPlanMode`로 계획을 제시하면 화면이 계획과 선택지를 보여 준다. 사용자가 승인하면 웹 서버가 세 가지를 순서대로 보낸다. 사용자가 고른 모드에 맞춘 세션의 `tools` 갱신, 승인 결과, 계획대로 진행하라는 `user.message`다. 승인 결과는 에이전트에게 짧은 한 줄로 턴을 끝내라고 알리고 작업은 그 뒤의 메시지에서 시작한다. 승인이 도구 결과로만 전달되면 CMA의 `auto` 정책이 승인 뒤의 첫 쓰기 호출을 거절하기 때문이다(`docs/decisions/ADR-001-plan-approval-go-ahead-message.md`). 화면은 이 메시지를 사용자의 글로 표시하지 않는다.

`!`로 시작하는 줄(bash 모드)은 그 명령을 그대로 실행하라는 안내 블록과 함께 보낸다. 화면은 그 줄 바로 다음에 온 `bash` 호출의 명령이 입력한 명령과 같을 때만 권한 확인 없이 허용한다. 명령이 다르면 평소처럼 묻는다. plan mode에서는 bash 모드를 보내지 않는다.

`/`로 시작하는 줄은 명령이나 Skill이고, 둘 다 아닌 이름은 안내만 하고 보내지 않는다. 첫 단어 안에 `/`가 한 번 더 있으면 경로로 보고 메시지로 보낸다(`/mnt/outputs/uploads/notes.txt 요약해줘`). 파일을 올리거나 `@`로 파일을 고르면 화면이 그 경로를 입력란에 넣기 때문이다.

## 화면이 답하는 도구

에이전트 정의에 CMA의 custom tool 세 개가 있다. CMA는 이 도구의 호출을 실행하지 않고 세션을 멈춘 채 결과를 기다리며, 결과는 화면과 웹 서버가 만든다. 에이전트가 읽는 결과 문장은 웹 서버가 쓰고(`web/tools.js`) 화면에는 표시하지 않는다.

| 도구 | 에이전트가 쓰는 때 | 화면이 하는 일 |
| --- | --- | --- |
| `TodoWrite` | 세 단계 이상인 일의 할 일 목록을 쓰고 갱신할 때 | 사용자에게 묻지 않고 바로 결과를 보낸다. 목록은 대화 기록과 작업 중 표시줄 아래에 보인다. |
| `AskUserQuestion` | 요청이 모호해 답에 따라 할 일이 달라질 때 | 질문을 하나씩 보여 주고 고른 답을 보낸다. 직접 입력과 건너뛰기가 있다. |
| `ExitPlanMode` | plan mode에서 계획을 제시할 때 | 계획과 선택지를 보여 주고 승인이나 수정 요청을 보낸다. |

| 질문 | 계획 승인 |
| --- | --- |
| ![질문을 하나씩 보여 주는 상자](screens/desk-1280-dark-question.png) | ![계획과 승인 선택지](screens/desk-1280-light-plan.png) |

샘플 모드의 화면이다. 할 일 목록(`-todos`)과 파일 변경의 diff(`-diff`) 캡처도 `docs/screens/`에 있다.

알아 둘 점은 두 가지다. 같은 세션을 두 탭에서 열어 두면 두 탭이 `TodoWrite` 호출에 각각 결과를 보낸다. CMA는 같은 호출의 두 번째 결과를 오류 없이 받는다(`docs/verification/custom-tools.md`). `TodoWrite`의 결과 전송이 세 번 실패하면 화면은 오류를 보여 주고 더 보내지 않으며 세션은 결과를 기다리는 상태로 남는다. 페이지를 새로 고치면 화면이 결과를 다시 보낸다.

## 세션 사이의 기억

사용자마다 CMA memory store 하나가 있고 그 사용자의 모든 세션이 같은 store를 읽고 쓴다. 한 세션에서 기억해 달라고 한 내용을 다음 세션의 에이전트가 읽는다. 선택한 이유는 `docs/decisions/ADR-002-cma-memory-store-per-user.md`, 확인한 기록은 `docs/verification/memory-store.md`에 있다.

- store는 사용자가 세션을 시작하거나 `/memory`에서 memory를 추가할 때 만든다. 조회만으로는 만들지 않는다. ID는 DynamoDB의 그 사용자 항목(정렬 키 `memstore`)에 조건부 쓰기로 기록한다.
- 웹 서버는 세션을 만들 때 그 store를 `resources`에 `memory_store`로 붙이고 `tools`에 `memory_toolset_20261030`을 넣는다. store를 붙인 세션은 이 toolset이 없으면 CMA가 거절하므로 모든 권한 모드의 도구 목록에 들어 있다.
- 에이전트는 `memory_list`, `memory_search`, `memory_read`, `memory_write`, `memory_append`, `memory_str_replace`, `memory_delete`를 쓴다. 무엇을 저장하고 무엇을 저장하지 않는지는 시스템 프롬프트의 "기억" 부분이 정한다. 암호, API 키, 토큰과 민감한 개인 정보는 저장하지 않게 한다.
- 화면은 이 호출을 `Memory(read /경로)` 같은 줄로 보여 준다. store ID와 저장된 글을 감싸는 표시 줄은 화면에 나오지 않는다.
- `/memory`는 입력 상자 자리에 대화상자를 연다. 저장된 memory의 목록을 보고 한 건을 열어 고치거나 지우고 새 memory를 추가하고 전부 지운다. 수정은 열었을 때의 해시를 조건으로 보내고 그 사이에 에이전트가 바꿨으면 화면이 덮어쓰지 않고 다시 읽는다.
- store를 만들지 못하면 세션은 memory 없이 시작하고 화면이 한 번 알린다. 기록에 있는 store가 CMA에 없으면(앱 밖에서 삭제됨) 웹 서버가 기록을 지우고 새 store로 한 번 더 시도한다.
- 사용자 사이의 경계는 세션과 같이 소유자 테이블이다. 웹 서버는 store ID를 요청에서 받지 않고 로그인한 사용자의 기록에서만 읽는다. 다른 사용자의 memory ID로 요청하면 404로 답한다.

알아 둘 점은 네 가지다.

- 이벤트 스트림의 도구 호출에는 store ID가 있어서 그 store 주인의 브라우저가 이 값을 받는다. 화면은 표시하지 않는다.
- 전체 삭제는 store를 삭제한다. 열려 있던 세션의 memory 도구는 그 뒤로 store가 삭제됐다는 오류로 답하고 세션은 계속 쓸 수 있다. 새 세션부터 새 store를 쓴다.
- memory 한 건을 지워도 지우기 전의 글이 store의 버전 기록에 남는다. 화면과 웹 서버에는 버전을 읽는 경로가 없다. 글을 완전히 없애려면 전체 삭제를 쓴다.
- memory 도구는 모든 모드에서 묻지 않고 실행된다. 에이전트가 웹 페이지나 올린 파일에서 읽은 글이 승인 없이 저장될 수 있고 이후 세션이 그 글을 읽는다. 무엇을 저장하는지는 시스템 프롬프트의 지시에 달려 있으므로 저장된 내용은 `/memory`에서 확인한다.

## PWA의 캐시 범위

service worker는 앱의 틀만 캐시한다. HTML, 스크립트, 스타일시트, 글꼴, 아이콘이 대상이다. `/api/*`, `/auth/*`, SSE는 가로채지 않고 대화 내용은 Cache Storage에 저장하지 않는다. 오프라인에서는 틀과 오프라인 안내만 보인다.

| 파일 | 응답의 `Cache-Control` | CloudFront |
| --- | --- | --- |
| `/assets/*`(이름에 내용 해시) | `public, max-age=31536000, immutable` | 캐시함 |
| `/icons/*` | `public, max-age=86400` | 캐시함 |
| `/`, `/sw.js`, `/manifest.webmanifest` | `no-cache` | 캐시하지 않음 |
| `/api/*` | `no-store` | 캐시하지 않음 |

정적 파일은 로그인 없이 응답하고 `/api/*`만 로그인을 요구한다. 새 버전을 배포하면 열려 있는 앱이 새 service worker를 받아 "새 버전" 안내를 보여 준다.

## 실행 환경에서 알아 둘 것

- 세션이 15분(900초) 넘게 쉬면 tool runner 컨테이너가 새로 만들어진다. 대화는 이어지지만 `/mnt/workspace`의 파일은 없어진다. 남겨야 하는 파일은 `/mnt/outputs`에 저장한다.
- 답을 쓰는 도중 Esc로 중단하면 그때까지 화면에 나온 글은 CMA의 기록에 남지 않는다. 새로 고침 뒤에는 그 줄이 없고 에이전트도 그 내용을 알지 못한다.
- `icn-eks-01`의 CloudWatch Application Signals 자동 계측이 Pod에 적용된다. 요청 경로, 응답 코드, AWS SDK 호출이 같은 계정의 CloudWatch로 전송된다(`docs/verification/deploy.md`).
- Pod는 `general` 노드 풀의 private subnet 노드에서만 실행된다. 배포 전과 후의 확인 기록은 `docs/verification/deploy.md`에 있다.
- Karpenter가 노드를 통합하면 Pod가 교체된다. 교체되는 Pod는 20초 동안 요청을 계속 처리한 뒤 종료하고 새 Pod는 ALB가 대상을 정상으로 판정한 뒤에 요청을 받는다. 그 Pod에 열려 있던 스트림은 끊기고 화면이 다시 연결한다.
