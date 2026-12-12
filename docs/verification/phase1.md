# 1단계 확인 실험 기록

2026-12-10에 서울 리전의 CMA 엔드포인트를 실제로 호출해 설계 문서 15장의 항목을 확인한 기록이다. 실험 스크립트는 `scripts/spike/`에 있고 `scripts/spike/run.sh <스크립트>`로 실행한다. 받은 이벤트는 식별자를 자리 표시로 바꿔 `web/tests/fixtures/`에 저장했다. 원본은 `docs/verification/raw/`에 있고 커밋하지 않는다.

실험이 만든 임시 에이전트는 모두 archive했고 세션은 삭제했다.

## 설계 문서 15장 항목별 결과

| 항목 | 결과 | 확인한 내용 | 근거 |
| --- | --- | --- | --- |
| 15-1 세 모델과 세션별 모델 지정 | 성공 | `agent_with_overrides`의 `model`로 Opus 5.5, Sonnet 5.5, Haiku 5.5를 지정한 세션이 모두 `end_turn`으로 답했다. 세션 생성 0.21초에서 0.23초, 한 문장 응답 1.8초에서 3.0초. | `02-models.mjs`, `text-turn.json` |
| 15-2 Seoul MCP | 성공 | 게이트웨이 대상 `seoul`이 기존 런타임을 호출했다. 에이전트는 `seoul___get_population`을 호출했고 결과는 오류가 아니었다. 도구 이름은 `<대상 이름>___<도구 이름>` 형태다. | `03-seoul-mcp.mjs`, `seoul-mcp.json` |
| 15-3 SDK 클라이언트 | 성공, 일부는 6단계에서 확인 | `@anthropic-ai/bedrock-sdk` 1.3.0의 `AnthropicBedrock`이 SigV4로 서명하고 beta 헤더를 직접 추가한다. Pod Identity 자격 증명 서명은 Pod를 배포한 뒤 확인한다. | `01-sdk.mjs` |
| 15-4 delta 프레임과 도구 이벤트 | 성공, SSE 경로는 6단계에서 확인 | delta 50개를 이어 붙인 문자열이 완성된 `agent.message`의 텍스트와 같았다. 첫 delta까지 1.9초, 턴 전체 3.7초. CloudFront와 ALB를 거친 SSE는 배포 뒤 확인한다. | `07-deltas.mjs`, `deltas.json` |
| 15-5 Skills mount와 산출물 쓰기 | 성공 | `/mnt/skills`에 세 Skill이 보였고 `seoul-chart`로 만든 PNG가 S3 `outputs/<세션 ID>/`에 저장됐다. 차트의 한글은 나눔스퀘어로 표시됐다. 시간은 아래 "측정값"에 있다. | `05-skills-outputs.mjs`, `skills-outputs.json` |
| 15-6 세션 갱신과 권한 | 성공 | `requires_action`으로 멈춘 상태에서 `tools`를 갱신할 수 있었고 그 뒤 허용을 보내 진행했다. 턴이 끝난 뒤 갱신한 정책은 다음 호출에 적용됐다. 실행 중 갱신은 400이다. | `06-permissions.mjs`, `permission-allow.json` |
| 15-7 Seoul MCP 런타임 조회 | 성공 | 사전 점검에서 확인했다(`preflight.md`). 앞선 `AccessDeniedException`은 런타임 ID가 틀렸을 때의 응답이다. 목록 조회에 `--query`와 `--output text`를 함께 쓰면 페이지마다 query가 적용되어 ID가 `None`으로 나왔다. | `scripts/preflight.sh` |
| 15-8 노드와 subnet | 성공 | 사전 점검에서 확인했다. `general` 노드는 private subnet 세 곳에 있고 내부 ALB는 그 세 subnet에 둔다. | `preflight.md` |
| 15-9 유휴 뒤 재개 | 성공, 화면 안내 필요 | 유휴 제한(900초)을 넘겨 16.5분 쉰 세션이 오류 없이 다음 메시지에 답했다. 실행 환경은 새것으로 바뀌어 `/mnt/workspace`의 파일이 없어졌고, 이를 알리는 이벤트는 없다. | `09-idle.mjs`, `idle-resume.json` |
| 15-10 라이선스 | 확인 | tool runner 번들과 예제는 AWS Intellectual Property License라서 커밋하지 않는다. 이미지에 추가한 나눔스퀘어와 나눔고딕은 SIL Open Font License 1.1이고 라이선스 파일을 `runner/fonts/`에 두었다. Debian 패키지(python3-pandas, python3-matplotlib, curl, jq, ripgrep)는 각 패키지의 오픈 소스 라이선스를 따른다. | `runner/Dockerfile` |
| 15-11 도쿄 웹 검색 | 성공, 품질은 보완 필요 | 서울 세션이 도쿄 게이트웨이의 `web___WebSearch`를 호출했고 답에 결과 URL 여덟 개를 인용했다. 도구 입력에 `userLocation`은 없다. 첫 검색어 "서울 12월 축제 행사 추천"의 상위 결과에는 2024년 기사와 일본어 페이지가 섞여 있었고, 모델이 검색어를 바꿔 한 번 더 검색했다. | `04-web-search.mjs`, `web-search.json` |
| 15-12 connector의 CloudFormation 지원 | 성공 | `AWS::BedrockAgentCore::GatewayTarget`의 connector 대상으로 스택을 만들었다. | `infra/web-search.yaml` |
| 15-13 웹 검색 요금 | 확인 | 매월 처음 5,000건이 무료이고 그 뒤에는 1,000건에 7.00 USD다. 무료 건수는 계정이 속한 조직 전체와 모든 상용 리전이 함께 쓴다. 2026-12-10에 AgentCore 요금 페이지에서 읽었다. | https://aws.amazon.com/bedrock/agentcore/pricing/ |

## 확정한 호출 형태

Task 8, 9, 15가 이 표의 값을 쓴다.

| 항목 | 값 |
| --- | --- |
| 클라이언트 생성 | `new AnthropicBedrock({ awsRegion })`. 자격 증명은 기본 체인을 쓴다. `AWS_BEARER_TOKEN_BEDROCK`이 있으면 SDK가 SigV4보다 먼저 쓰므로 설정하지 않는다. |
| 요청 주소 | `https://bedrock.<리전>.amazonaws.com/anthropic/v1/agents`, `/v1/sessions`. SDK가 경로를 직접 만든다. |
| 헤더 | SDK가 `anthropic-beta: managed-agents-2026-04-01`과 `anthropic-version: 2026-10-21`을 직접 추가한다. 코드에서 덮어쓰지 않는다. |
| 재시도 0회 | 요청별 옵션 `{ maxRetries: 0 }`. 실패하는 요청이 한 번만 전송되는 것을 확인했다. 클라이언트 기본값은 2다. |
| 에이전트 생성 | `client.beta.agents.create({ name, model, system, execution_identity: { type: 'aws_role', role_arn }, mcp_servers, tools, skills })`. 응답에 `id`와 `version`이 있다. |
| MCP 서버 | `{ type: 'aws_agentcore_gateway', name, gateway_arn }`. 도쿄 게이트웨이의 ARN도 그대로 쓴다. |
| 도구 정책 | `{ type: 'agent_toolset_20260401', default_config: { enabled, permission_policy }, configs: [{ name, enabled, permission_policy }] }`와 `{ type: 'mcp_toolset', mcp_server_name, default_config }`. 정책은 `{ type: 'always_allow' }`, `{ type: 'always_ask' }`, `{ type: 'auto' }`. `configs`에 `web_fetch`나 `web_search`를 적으면 400이다. |
| Skills | 에이전트의 `skills: [{ type: 's3_mount', mount_path: '/mnt/skills', region, s3_uri: 's3://<버킷>/skills/' }]`. `bash` 정책이 `auto`여도 Skill 목록이 모델에 전달됐다. |
| 세션 생성 | `client.beta.sessions.create({ agent, environment_id: <런타임 ARN>, title, resources })`. `agent`는 에이전트 ID 문자열이거나 `{ type: 'agent_with_overrides', id, model, tools }`. `execution_identity`를 적지 않으면 에이전트의 역할을 쓴다. |
| 산출물 폴더 | 세션의 `resources: [{ type: 's3_mount', mount_as: 'read_write', mount_path: '/mnt/outputs', region, s3_uri: 's3://<버킷>/outputs/{session_id}/', is_output: true }]`. `{session_id}`는 서비스가 채운다. |
| 스트림 | `client.beta.sessions.events.stream(sessionId, { event_deltas: ['agent.message', 'agent.thinking'] }, { signal })`. 스트림은 연 뒤의 이벤트만 보낸다. 지난 이벤트는 다시 보내지 않는다. |
| 이벤트 전송 | `client.beta.sessions.events.send(sessionId, { events: [...] }, { maxRetries: 0 })`. |
| 지난 이벤트 조회 | `client.beta.sessions.events.list(sessionId, { limit: 100, order: 'asc' })`. `data` 배열과 다음 페이지 정보를 돌려준다. |
| 세션 갱신 | `client.beta.sessions.update(sessionId, { agent: { tools } })`. `tools`는 전체 교체다. 세션이 실행 중이면 400(`Cannot update agent while session is running. Send a user.interrupt event first.`)이다. |
| 권한 응답 | `{ type: 'user.tool_confirmation', tool_use_id, result: 'allow' }` 또는 `{ ..., result: 'deny', deny_message }`. |
| 중단 | `{ type: 'user.interrupt' }`. |
| 사용자 메시지 | `{ type: 'user.message', content: [{ type: 'text', text }] }`. |

## 이벤트 형태

| 이벤트 | 형태 |
| --- | --- |
| 내장 도구 호출 | `agent.tool_use`: `id`, `name`, `input`, `evaluated_permission`(`allow`, `ask`, `deny`), `evaluation` |
| 내장 도구 결과 | 실행된 결과는 `user.tool_result`, 거부와 중단의 결과는 `agent.tool_result`. 둘 다 `tool_use_id`, `content`, `is_error` |
| MCP 도구 호출 | `agent.mcp_tool_use`: `id`, `mcp_server_name`, `name`(`seoul___get_population`), `input`, `evaluated_permission`, `evaluation` |
| MCP 도구 결과 | `agent.mcp_tool_result`: `mcp_tool_use_id`, `content`, `is_error` |
| 웹 검색 결과 | text 블록 하나에 JSON 문자열. `{ id, results: [{ title, url, text, publishedDate }] }` |
| 웹 검색 입력 | `query`, `maxResults`(1에서 25, 기본 10), `filters.domainFilter.include`와 `exclude`, `filters.publishedDateFilter.from`과 `to` |
| 권한 대기 | `session.status_idle`의 `stop_reason: { type: 'requires_action', event_ids: [<도구 호출 ID>] }`. 도구 호출 이벤트 28밀리초 뒤에 왔다. SDK 문서는 대기 이벤트가 늦거나 오지 않을 수 있으니 `evaluated_permission`이 `ask`인 도구 호출이 오면 바로 물으라고 적는다. |
| `auto` 정책의 평가 | `evaluation: { type: 'auto', evaluated_permission: { type: 'allow' 또는 'ask', reason_code } }`. `echo`는 `allow`, `curl ... \| sh`는 `ask`(`reason_code: 'indeterminate'`)였다. |
| 거부 결과 | `agent.tool_result`, `is_error: true`, 텍스트 `Permission to use bash has been rejected. Rejection message: <deny_message>` |
| 중단 | `agent.tool_result`(`is_error: true`, `Tool execution was interrupted before completion. Please retry.`), `user.interrupt`, `session.status_idle`(`end_turn`) 순서. 중단 뒤의 세션은 새 메시지를 받는다. |
| delta | `{ type: 'event_start', event: { id, type: 'agent.message' } }`, `{ type: 'event_delta', event_id, delta: { type: 'content_delta', index, content: { type: 'text', text } } }`, 그 뒤에 같은 `id`의 완성된 `agent.message`. delta 프레임에는 `id`와 `processed_at`이 없다. |
| 생각 | delta를 요청하지 않으면 `agent.thinking`에는 `id`, `type`, `processed_at`만 있다. |
| 사용량 | 턴이 끝날 때 `session.usage`. `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation`, `active_seconds`, `list_cost: { amount, currency }`. `amount`는 통화의 최소 단위(센트)를 적은 문자열이다. |
| 오류 | `session.error`의 `error: { type, message, retry_status: { type } }`. 없는 런타임을 지정한 세션은 생성은 되고, 메시지를 보내면 `session.error`(`The sandbox could not be started, because access was denied. ...`)와 오류인 `user.tool_result` 뒤에 `stop_reason: { type: 'retries_exhausted' }`로 멈춘다. |
| 그 밖의 프레임 | `session.status_running`, `session.thread_status_running`, `session.thread_status_idle`, `span.model_request_start`, `span.model_request_end`(`model_usage` 포함), 보낸 이벤트의 되돌림(`user.message`, `user.tool_confirmation`, `user.interrupt`) |

`user.message`의 `sent_by`에는 호출자 역할의 ARN과 고유 ID가 들어 있다. 웹 서버는 이 필드를 브라우저로 보내지 않는다.

## 측정값

| 측정 | 값 |
| --- | --- |
| 세션 생성 | 0.21초에서 0.23초 |
| 스트림의 첫 프레임 | 0.14초에서 0.43초 |
| 한 문장 응답(도구 없음) | Haiku 1.8초, Sonnet 2.4초, Opus 3.0초 |
| 새 세션의 첫 도구 호출까지 | 메시지 뒤 11.0초(Skill 목록을 읽고 `read`를 호출) |
| 첫 `read` 결과 | 호출 뒤 0.2초 |
| 첫 `bash`(pandas와 matplotlib로 차트 생성) | 31.3초. 같은 스크립트는 개발 서버의 같은 이미지에서 0.6초다. 새 microVM에서 Python 라이브러리를 처음 읽는 시간으로 본다. |
| 같은 세션의 다음 `bash` | 0.7초 |
| 차트 요청 한 턴 전체 | 47.5초 |
| 중단 요청에서 대기 상태까지 | 0.3초 |
| 한 문장 응답의 표시 비용 | `list_cost.amount` 2(0.02 USD), 캐시 쓰기 7,693 토큰 |

## 유휴 뒤 재개

`09-idle.mjs`가 `/mnt/workspace/keep.txt`를 쓰고 16.5분 기다린 뒤 같은 세션에 그 파일을 다시 요청했다.

| 확인 | 결과 |
| --- | --- |
| 두 번째 메시지의 처리 | `end_turn`으로 끝났다. `session.error`와 `session.status_rescheduled`는 없었다. |
| 작업 폴더의 파일 | `cat: /mnt/workspace/keep.txt: No such file or directory`. 폴더가 비어 있었다. |
| 재개에 걸린 시간 | 메시지에서 도구 호출까지 1.4초, 도구 호출에서 결과까지 1.5초. 쉬기 전의 같은 호출은 합쳐서 1.4초였다. |
| 대화 내용 | 모델은 이전 대화를 그대로 알고 있었다. 사라지는 것은 실행 환경의 파일이다. |

실행 환경이 바뀌었다는 신호가 이벤트에 없으므로 화면이 직접 안내한다. 마지막 이벤트에서 15분이 넘게 지난 세션에 메시지를 보내면 "작업 폴더의 파일은 초기화됐을 수 있고 산출물 폴더의 파일은 그대로"라는 안내 줄을 보여 준다. 에이전트의 system prompt에도 이전 파일이 필요하면 먼저 있는지 확인하라고 적었다.

## 스모크 테스트

`node scripts/smoke.mjs`는 배포한 에이전트 `cma-desk`를 웹 서버와 같은 모듈(`web/cma.js`)로 호출한다. 2026-12-10 실행에서 17개 확인이 모두 통과했다.

| 대상 | 확인 | 결과 |
| --- | --- | --- |
| Opus 5.5 | `end_turn`, `seoul___` 도구 호출, `web___WebSearch` 호출, 답에 검색 결과 URL, 도구 오류 없음 | 통과, 18.4초, 인용 URL 3개 |
| Sonnet 5.5 | 같은 다섯 가지 | 통과, 11.6초, 인용 URL 2개 |
| Haiku 5.5 | 같은 다섯 가지 | 통과, 12.1초, 인용 URL 3개 |
| Sonnet 5.5, `seoul-chart` Skill | `end_turn`, S3 `outputs/<세션 ID>/`에 PNG | 통과, 42초, `chart.png`와 `data.csv` |

질문은 "강남역 지금 혼잡도를 알려 주고, 서울 12월 축제를 웹에서 찾아 출처와 함께 한 줄로 알려 주세요"이고 권한 모드는 `bypass`다. 세션 네 개는 끝난 뒤 삭제했다.

## 실험 뒤에 정한 것

- `anthropic-version` 헤더는 SDK가 보내는 값을 그대로 쓴다. 설계 문서의 `2023-06-01`은 AWS 문서의 예시였고 SDK 1.3.0은 `2026-10-21`을 보낸다.
- 웹 서버는 세션을 만들 때 `execution_identity`를 적지 않는다. 세션은 에이전트의 역할을 쓰고, 웹 서버 역할에는 `iam:PassRole`이 필요 없다. AWS 참고 템플릿의 설명("a session create that names a role passes it for the new session")과 실험 결과가 일치한다. Pod의 역할로는 6단계에서 확인한다.
- tool runner 역할의 세션 연결 권한을 자기 세션으로 좁힌 정책에서 도구가 정상 실행됐다.
- 이미지의 환경 변수 `MATPLOTLIBRC`가 도구에 전달된다. 도구는 uid 65534로 실행되고 `HOME`은 `/workspace`다.
- 권한 확인 상자는 `evaluated_permission`이 `ask`인 도구 호출 이벤트로 연다. `requires_action`의 `event_ids`는 같은 ID를 다시 확인하는 용도로만 쓴다.
- "다시 묻지 않음"은 대기 중인 호출에 허용을 보내고 세션의 `tools`를 갱신하는 두 요청으로 동작한다. 멈춘 상태에서 정책을 바꿔도 이미 대기 중인 호출은 허용을 보내야 진행한다.
- 웹 검색에는 위치 지정이 없다. 에이전트의 system prompt에 한국어 검색어에 지역 이름과 연도를 넣고, 최근 정보는 `publishedDateFilter`로 좁히라고 적는다.
- 상태 줄의 토큰과 비용은 `session.usage` 프레임으로 채운다.
- 새 세션의 첫 차트는 30초 넘게 걸린다. 화면의 진행 표시 줄이 그동안 경과 시간을 보여 준다.

## 실험 스크립트

| 스크립트 | 확인하는 것 |
| --- | --- |
| `01-sdk.mjs` | SDK가 보내는 주소와 헤더, 재시도 옵션. `--ping`은 사전 점검이 쓴다. |
| `02-models.mjs` | 세 모델 |
| `03-seoul-mcp.mjs` | Seoul MCP |
| `04-web-search.mjs` | 웹 검색 |
| `05-skills-outputs.mjs` | Skills mount와 산출물 폴더 |
| `06-permissions.mjs` | 권한 확인, 세션 갱신, 거부, 중단 |
| `07-deltas.mjs` | delta와 오류 |
| `08-auto.mjs` | `auto` 정책, 역할을 적지 않은 세션 |
| `09-idle.mjs` | 유휴 뒤 재개(약 17분) |
| `remask.mjs` | 원본에서 fixture를 다시 만든다. |

10번부터 18번까지의 스크립트와 결과는 `blog-checks.md`에 있다.
