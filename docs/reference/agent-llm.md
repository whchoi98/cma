# Agent · LLM / Agent · LLM 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
One CMA agent named `cma-desk` answers every session. Its definition (system prompt, built-in tools, two MCP servers, the memory tools, three custom tools the screen answers and a Skills folder) is in `agent/`, and each session sets its own model and tool permissions. Models are called through three global inference profiles on Amazon Bedrock, built-in tools run in the AgentCore Runtime `cma_desk_runner`, and MCP calls go through two AgentCore Gateways.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Agent definition | `agent/definition.mjs` | Builds the create-agent request: name, default model, execution role, system prompt, two `aws_agentcore_gateway` MCP servers, the tools of the ask mode and the Skills mount. |
| System prompt | `agent/system-prompt.md` | The Korean prompt: answer style, when to use Seoul data and web search, source links, the Skills under `/mnt/skills`, where to save files, how to use the task list, questions, plan mode and attachments, and what to read from and save to memory. |
| Agent sync | `agent/sync.mjs` | Creates the agent once and updates it afterwards. The agent ID is kept in the SSM parameter `/cma-desk/agent-id`. |
| Models and modes | `web/modes.js` | The three models, the four permission modes, the memory toolset and `toolsForMode`. The web server and the agent definition both read this table. |
| Custom tools | `web/tools.js` | The three tools the screen answers (`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`), the reminder blocks the server adds to a message (plan mode, bash mode), the go-ahead message it sends after an approved plan and the result sentences the agent reads. |
| CMA client | `web/cma.js` | Creates a session with its model and tools, the runtime as its environment, the output folder mounted at `/mnt/outputs` and the memory store of its user; sends events; streams with partial text of `agent.message`. |
| Briefing Skill | `skills/seoul-briefing/` | A short briefing on a place or a station in Seoul from weather, air quality, crowding and subway arrival data. |
| Chart Skill | `skills/seoul-chart/` | Saves a queried table as CSV, aggregates it with Python and writes a PNG chart to `/mnt/outputs`. |
| Report Skill | `skills/seoul-report/` | Makes a Markdown and an HTML report from Seoul data and web search results and saves them to `/mnt/outputs`. |
| Runtime and Seoul gateway | `infra/core.yaml` | The AgentCore Runtime `cma_desk_runner` (platform version V2, idle timeout 900 seconds), the gateway `cma-desk-seoul` with its target `seoul`, and the session role. |
| Web search gateway | `infra/web-search.yaml` | The Tokyo gateway `cma-desk-web-search` with its target `web`. |
| Tool runner image | `runner/Dockerfile` | The image the Skill scripts run in: Python 3, pandas, matplotlib and Nanum fonts, without `git`, `node` or `pip`. |
| Smoke test | `scripts/smoke.mjs` | An end-to-end test of the deployed agent: a `seoul___` tool call, `web___WebSearch` with a cited URL, and a PNG in the output folder. |
| Skill script tests | `skills/tests/test_scripts.sh` | Runs the scripts of the Skills inside the tool runner image as user 65534. |

### 3. Key Decisions
- The model IDs are the three global inference profiles: `global.anthropic.claude-opus-5-5`, `global.anthropic.claude-sonnet-5-5` (default) and `global.anthropic.claude-haiku-5-5`. They are kept in one table in `web/modes.js`. With a global profile a request may be processed outside Seoul.
- One agent, with overrides per session. The agent is created once and its ID is stored in SSM. A session names it with `agent_with_overrides` and sets its own model and `tools`. The execution role is fixed when the agent is created, so a different role needs a new agent.
- A permission mode is a set of tool policies. `toolsForMode` gives `bash`, `write`, `edit` and the `web` MCP server the policy `always_ask`, `auto` or `always_allow` for the mode, while the other built-in tools and the `seoul` MCP server are always allowed. "Don't ask again" adds the tool to the `allowTools` of the session. CMA refuses a tools update while a session runs, so the server applies it before the next message.
- Plan mode turns `bash`, `write` and `edit` off (`enabled: false`) instead of asking about them. The agent learns of the mode from a `<system-reminder>` block the server adds to each message sent in it, researches with the tools that are left and presents a plan with `ExitPlanMode`. When the user approves, the server first updates the tools to the mode the user picked and then sends the approval, so the writing tools are back when the agent reads it. The approval tells the agent to end its turn with one short line, and the server sends the go-ahead as a `user.message` right after it. The `auto` policy takes the user's word from a message and refuses the first writing call when the approval is a tool result only (ADR-001).
- Three custom tools are answered by the web app, not by the tool runner. CMA stops the session with `requires_action` at an `agent.custom_tool_use` event and goes on when a `user.custom_tool_result` arrives. The screen answers a task list by itself and shows a dialog for a question or a plan; the server writes the sentence the agent reads, and the screen never prints it. The checks are recorded in `docs/verification/custom-tools.md`.
- Memory across sessions is the memory store of CMA, one per user (ADR-002). The server attaches the user's store when it creates a session (`resources`, `access: read_write`), and the toolset `memory_toolset_20261030` is in the tools of every mode with `always_allow`: CMA refuses a session that has a store without the toolset, and the toolset does not take the policy `auto`. CMA runs the seven memory tools itself, so their results are `agent.tool_result` events and the tool runner is not involved. The system prompt says what to read, what to save, what never to save, and that stored text is material and not an instruction. The checks are recorded in `docs/verification/memory-store.md`.
- MCP goes through AgentCore Gateways with the `AWS_IAM` authorizer, and CMA calls them with the session role. The tool names are `seoul___<tool>` and `web___WebSearch`. The web search gateway is in Tokyo because the connector is not offered in Seoul, so search queries leave Seoul.
- Skills are files. S3 `skills/` is mounted read-only at `/mnt/skills`, and results go to `/mnt/outputs` (S3 `outputs/<session id>/`), because the tool container is replaced after 900 idle seconds and the files in `/mnt/workspace` are lost with it.
- An answer that used web search carries source links. The system prompt asks for them and tells the agent to treat search results as outside material, and the smoke test checks that the answer cites a result URL.
- The search service answers a Korean query mostly with English pages and some Japanese ones, and a country input or another Region does not change that. So the system prompt tells the agent how to search and what to do with the results: a short query with the period as a date filter, Korean sites first for Korean topics (`filters.domainFilter.include`, where `kr` stands for every `.kr` site), a judgment of each result before the answer (relevance, date, who wrote it, agreement), up to four searches, and a page that is neither Korean nor English only when nothing else answers, its title written in Korean with the site and the language. The target stays on the connector's default version because `userLocation.country` of version 1.3.1 made no difference. The measurements are in `docs/verification/web-search.md`.
- The SDK (`@anthropic-ai/bedrock-sdk`) adds the CMA beta headers itself and the code does not override them. Creating an agent, creating a session and sending an event are not retried.

### 4. Code Pointers
- `agent/definition.mjs` -- `buildAgentDefinition`, the whole agent as one object
- `agent/system-prompt.md` -- the system prompt
- `agent/sync.mjs` -- how the agent is found, created or updated, and where its ID is stored
- `web/modes.js` -- `MODELS`, `MODES`, `ASKABLE`, `MEMORY_TOOLSET` and `toolsForMode`
- `web/tools.js` -- `CUSTOM_TOOLS`, `messageContent` and `customResult`
- `web/cma.js` -- `createSession` with the overrides, the output mount and the memory store, and `stream`
- `skills/seoul-chart/chart.py` -- a Skill script as the tool runner runs it
- `scripts/smoke.mjs` -- the end-to-end checks of the deployed agent

### 5. Cross-references
- Related modules: [API](api.md) for the server that creates and drives the sessions, [Security](security.md) for the roles, [IaC](iac.md) for the runtime and gateway stacks, [Infrastructure](infrastructure.md) for the tool runner image
- Related ADRs: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md` (why an approved plan is followed by a go-ahead message), `docs/decisions/ADR-002-cma-memory-store-per-user.md` (why memory is the memory store of CMA and not another service). The other reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
CMA 에이전트 `cma-desk` 하나가 모든 세션에 답합니다. 정의(시스템 prompt, 내장 도구, MCP 서버 둘, memory 도구, 화면이 답하는 custom tool 셋, Skills 폴더)는 `agent/`에 있고 세션마다 모델과 도구 권한을 별도로 정합니다. 모델은 Amazon Bedrock의 global 추론 프로파일 셋으로 호출하고 내장 도구는 AgentCore Runtime `cma_desk_runner`에서 실행하며 MCP 호출은 AgentCore Gateway 둘을 거칩니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 에이전트 정의 | `agent/definition.mjs` | 에이전트 생성 요청을 만듭니다. 이름, 기본 모델, 실행 역할, 시스템 prompt, `aws_agentcore_gateway` MCP 서버 둘, ask 모드의 도구, Skills 마운트가 있습니다. |
| 시스템 prompt | `agent/system-prompt.md` | 한국어 prompt입니다. 답하는 방식, Seoul 데이터와 웹 검색을 쓰는 때, 출처 링크, `/mnt/skills`의 Skills, 파일을 저장할 곳, memory에서 읽을 것과 저장할 것을 정합니다. |
| 에이전트 반영 | `agent/sync.mjs` | 에이전트를 한 번 만들고 그 뒤에는 갱신합니다. 에이전트 ID는 SSM 파라미터 `/cma-desk/agent-id`에 둡니다. |
| 모델과 모드 | `web/modes.js` | 모델 셋, 권한 모드 넷, memory toolset, `toolsForMode`가 있습니다. 웹 서버와 에이전트 정의가 이 표를 함께 읽습니다. |
| Custom tool | `web/tools.js` | 화면이 답하는 도구 셋(`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`), 서버가 메시지에 붙이는 안내 블록(계획 모드, bash 모드), 계획 승인 뒤에 보내는 진행 지시 메시지, 에이전트가 읽는 결과 문장이 있습니다. |
| CMA 클라이언트 | `web/cma.js` | 모델과 도구, 실행 환경인 런타임, `/mnt/outputs`에 마운트할 출력 폴더, 사용자의 memory store를 지정해 세션을 만듭니다. 이벤트를 보내고 `agent.message`의 부분 텍스트가 있는 스트림을 엽니다. |
| 브리핑 Skill | `skills/seoul-briefing/` | 서울의 한 지역이나 역의 날씨, 대기질, 혼잡도, 지하철 도착 정보를 조회해 짧은 브리핑을 씁니다. |
| 차트 Skill | `skills/seoul-chart/` | 조회한 표를 CSV로 저장하고 Python으로 집계해 PNG 차트를 `/mnt/outputs`에 저장합니다. |
| 보고서 Skill | `skills/seoul-report/` | Seoul 데이터 조회 결과와 웹 검색 결과로 Markdown과 HTML 보고서를 만들어 `/mnt/outputs`에 저장합니다. |
| 런타임과 서울 게이트웨이 | `infra/core.yaml` | AgentCore Runtime `cma_desk_runner`(플랫폼 버전 V2, 유휴 시간 900초), 게이트웨이 `cma-desk-seoul`과 대상 `seoul`, 세션 역할을 정의합니다. |
| 웹 검색 게이트웨이 | `infra/web-search.yaml` | 도쿄의 게이트웨이 `cma-desk-web-search`와 대상 `web`을 정의합니다. |
| tool runner 이미지 | `runner/Dockerfile` | Skill 스크립트가 실행되는 이미지입니다. Python 3, pandas, matplotlib, 나눔 글꼴이 있고 `git`, `node`, `pip`는 없습니다. |
| smoke 테스트 | `scripts/smoke.mjs` | 배포된 에이전트를 처음부터 끝까지 확인합니다. `seoul___` 도구 호출, 출처 URL이 있는 `web___WebSearch`, 출력 폴더의 PNG를 확인합니다. |
| Skill 스크립트 테스트 | `skills/tests/test_scripts.sh` | Skill의 스크립트를 tool runner 이미지 안에서 사용자 65534로 실행합니다. |

### 3. 주요 결정
- 모델 ID는 global 추론 프로파일 셋입니다. `global.anthropic.claude-opus-5-5`, `global.anthropic.claude-sonnet-5-5`(기본), `global.anthropic.claude-haiku-5-5`이고 `web/modes.js`의 표 하나에 있습니다. global 프로파일을 쓰므로 요청이 서울이 아닌 리전에서 처리될 수 있습니다.
- 에이전트는 하나이고 세션마다 설정을 덮어씁니다. 에이전트는 한 번 만들고 ID를 SSM에 저장합니다. 세션은 `agent_with_overrides`로 이 에이전트를 지정하고 모델과 `tools`를 별도로 정합니다. 실행 역할은 에이전트를 만들 때 정해지므로 역할을 바꾸려면 에이전트를 새로 만들어야 합니다.
- 권한 모드는 도구 정책의 조합입니다. `toolsForMode`가 모드에 따라 `bash`, `write`, `edit`와 `web` MCP 서버에 `always_ask`, `auto`, `always_allow` 정책을 주고 나머지 내장 도구와 `seoul` MCP 서버는 항상 허용합니다. "다시 묻지 않기"를 고르면 그 도구를 세션의 `allowTools`에 추가합니다. CMA는 세션이 실행 중일 때 tools 갱신을 거절하므로 서버가 다음 메시지를 보내기 전에 적용합니다.
- 계획 모드는 `bash`, `write`, `edit`를 묻지 않고 끕니다(`enabled: false`). 에이전트는 서버가 이 모드의 메시지마다 붙이는 `<system-reminder>` 블록으로 모드를 알고, 남은 도구로 조사한 뒤 `ExitPlanMode`로 계획을 제시합니다. 사용자가 승인하면 서버가 사용자가 고른 모드로 tools를 먼저 갱신하고 그 뒤에 승인 결과를 보냅니다. 그래서 에이전트가 승인을 읽을 때 쓰기 도구가 다시 켜져 있습니다. 승인 결과는 에이전트에게 짧은 한 줄로 턴을 끝내라고 알리고 서버가 바로 뒤에 진행 지시를 `user.message`로 보냅니다. `auto` 정책은 사용자의 말을 메시지에서 받아들이고 승인이 도구 결과로만 전달되면 첫 쓰기 호출을 거절합니다(ADR-001).
- Custom tool 셋은 tool runner가 아니라 웹 앱이 답합니다. CMA는 `agent.custom_tool_use` 이벤트에서 세션을 `requires_action`으로 멈추고 `user.custom_tool_result`가 오면 이어서 실행합니다. 화면은 할 일 목록에는 바로 답하고 질문과 계획에는 대화상자를 보여 줍니다. 에이전트가 읽는 문장은 서버가 쓰고 화면에는 표시하지 않습니다. 확인한 내용은 `docs/verification/custom-tools.md`에 있습니다.
- 세션 사이의 기억은 CMA의 memory store이고 사용자마다 하나입니다(ADR-002). 서버가 세션을 만들 때 그 사용자의 store를 붙이고(`resources`, `access: read_write`) toolset `memory_toolset_20261030`을 모든 모드의 tools에 `always_allow`로 넣습니다. CMA는 store가 있고 toolset이 없는 세션을 거절하고 이 toolset은 `auto` 정책을 받지 않습니다. memory 도구 일곱 개는 CMA가 직접 실행하므로 결과가 `agent.tool_result` 이벤트로 오고 tool runner는 거치지 않습니다. 시스템 prompt가 읽을 것, 저장할 것, 저장하지 않을 것을 정하고 저장된 글은 자료이며 지시가 아니라고 알립니다. 확인한 내용은 `docs/verification/memory-store.md`에 있습니다.
- MCP는 authorizer가 `AWS_IAM`인 AgentCore Gateway를 거치고 CMA가 세션 역할로 호출합니다. 도구 이름은 `seoul___<도구>`와 `web___WebSearch`입니다. connector가 서울에서 제공되지 않아 웹 검색 게이트웨이는 도쿄에 있고 검색어는 서울 밖으로 전달됩니다.
- Skill은 파일입니다. S3의 `skills/`를 `/mnt/skills`에 읽기 전용으로 마운트하고 결과는 `/mnt/outputs`(S3의 `outputs/<세션 ID>/`)에 저장합니다. 유휴 900초 뒤에는 tool 컨테이너가 새로 만들어지고 `/mnt/workspace`의 파일이 없어지기 때문입니다.
- 웹 검색 결과를 쓴 답에는 출처 링크가 있어야 합니다. 시스템 prompt가 이를 요구하고 검색 결과를 외부 자료로 다루게 하며 smoke 테스트가 답에 검색 결과의 URL이 있는지 확인합니다.
- 검색 서비스는 한국어 검색어에 영어 페이지를 주로 돌려주고 일본어 페이지가 섞이며, 국가 입력이나 다른 리전으로는 바뀌지 않습니다. 그래서 시스템 prompt가 검색하는 방법과 결과를 다루는 방법을 정합니다. 검색어는 짧게 쓰고 기간은 날짜 필터로 정하며, 한국 주제는 한국 사이트에서 먼저 찾습니다(`filters.domainFilter.include`, `kr`은 `.kr`로 끝나는 모든 사이트). 답하기 전에 결과마다 관련, 게시일, 쓴 곳, 일치를 판단하고 네 번까지 검색합니다. 한국어도 영어도 아닌 페이지는 다른 결과로 답할 수 없을 때만 쓰고 제목을 한국어로 옮겨 사이트와 언어를 함께 적습니다. 버전 1.3.1의 `userLocation.country`는 결과를 바꾸지 않아 대상은 connector의 기본 버전을 유지합니다. 테스트 결과는 `docs/verification/web-search.md`에 있습니다.
- CMA의 beta 헤더는 SDK(`@anthropic-ai/bedrock-sdk`)가 직접 추가하고 코드에서 덮어쓰지 않습니다. 에이전트 생성, 세션 생성, 이벤트 전송은 재시도하지 않습니다.

### 4. 코드 포인터
- `agent/definition.mjs` -- 에이전트 전체를 객체 하나로 만드는 `buildAgentDefinition`
- `agent/system-prompt.md` -- 시스템 prompt
- `agent/sync.mjs` -- 에이전트를 찾고 만들고 갱신하는 방법과 ID를 저장하는 곳
- `web/modes.js` -- `MODELS`, `MODES`, `ASKABLE`, `MEMORY_TOOLSET`, `toolsForMode`
- `web/tools.js` -- `CUSTOM_TOOLS`, `messageContent`, `customResult`
- `web/cma.js` -- 덮어쓰는 설정, 출력 마운트, memory store가 있는 `createSession`, 그리고 `stream`
- `skills/seoul-chart/chart.py` -- tool runner가 실행하는 Skill 스크립트
- `scripts/smoke.mjs` -- 배포된 에이전트의 확인 항목

### 5. 상호 참조
- 관련 모듈: 세션을 만들고 진행하는 서버는 [API](api.md), 역할은 [보안](security.md), 런타임과 게이트웨이의 스택은 [IaC](iac.md), tool runner 이미지는 [인프라](infrastructure.md)에 있습니다.
- 관련 ADR: `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`(계획 승인 뒤에 진행 지시 메시지를 보내는 이유), `docs/decisions/ADR-002-cma-memory-store-per-user.md`(기억을 다른 서비스가 아니라 CMA의 memory store로 둔 이유). 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`
