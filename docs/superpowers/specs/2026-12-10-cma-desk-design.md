# CMA Desk 설계

- 상태: 승인됨 (2026-12-10 사용자 승인. 18장의 두 질문은 답이 없어 기본값으로 진행)
- 작성일: 2026-12-10 (같은 날 웹 검색과 화면 방향을 추가)
- 위치: `~/my-project/apps/cma`
- 이름 `CMA Desk`와 자원 접두사 `cma-desk`는 가칭입니다.

## 1. 목적

Claude Managed Agents for Amazon Bedrock(2026-12-01 공지, preview. 이하 CMA)를 서울 리전에 구성하고, Claude Code가 그대로 실행되는 것처럼 보이고 동작하는 웹 화면에서 사용합니다. 에이전트는 Seoul MCP(`seoul-opendata-mcp`)로 서울 공공 데이터를 조회하고, Amazon Bedrock AgentCore Web Search로 웹을 검색하고, Skills를 사용합니다. 구조와 저장소 구성은 bma-openai를 참조합니다.

요청에 있는 조건은 다음과 같습니다.

- AgentCore Runtime은 V2로 서울 리전에 구성합니다.
- 접속 경로는 CloudFront, VPC origin, private subnet의 ALB, EKS Pod 순서입니다.
- 화면은 Claude Code 앱 디자인과 비슷하게 구성합니다.
- 화면은 Claude Code가 그대로 실행되는 것처럼 구성합니다.
- 사용자가 Claude Code 환경에 거부감이 없는 구성으로 합니다.
- 에이전트를 Seoul MCP에 연결하고 Skills를 쓸 수 있게 합니다.
- 웹 검색은 Amazon Bedrock AgentCore Web Search를 연결합니다.
- 모델은 서울 리전의 global 추론 프로파일로 Opus 5.5, Sonnet 5.5, Haiku 5.5를 사용하고 화면에서 선택합니다.
- PWA로 설치해 앱처럼 사용합니다(승인 뒤 2026-12-10에 추가된 조건).

화면 조건 세 가지는 다음과 같이 읽었습니다(작성자의 해석). 앱의 틀(세션 목록, 대화, 보조 창)은 Claude Code 앱의 배치를 따르고, 대화 영역은 Claude Code 터미널의 표시와 조작을 그대로 옮깁니다. Claude Code를 써 본 사람이 설명 없이 쓸 수 있는 것이 기준입니다. 용도는 시연과 블로그용 참조 구현으로 보았습니다(작성자의 해석).

## 2. 목표와 범위

### 2.1 목표

1. 서울 리전의 CMA 세션이 세 모델 중 선택한 모델로 답합니다.
2. 에이전트가 Seoul MCP 도구를 호출해 서울 데이터를 가져옵니다.
3. 에이전트가 AgentCore Web Search로 웹을 검색하고, 답에 출처 링크를 남깁니다.
4. 에이전트가 Skills(SKILL.md 폴더)를 읽고 따릅니다. Skill은 이미지를 다시 만들지 않고 추가합니다.
5. 대화 영역은 Claude Code의 표시와 조작을 따릅니다. 프롬프트 상자, `●` 도구 실행 줄과 `⎿` 결과 줄, 진행 표시 줄, 번호를 고르는 권한 확인, 슬래시 명령, 단축키가 있습니다.
6. 외부 접속은 CloudFront, VPC origin, 내부 ALB, Pod 경로만 사용하고 Pod는 private subnet에 배치합니다.
7. 로그인한 사용자만 사용하고, 사용자는 자기 세션만 봅니다.
8. 모든 자원을 코드로 만들고 정리 스크립트 하나로 삭제합니다.
9. 화면을 PWA로 설치해 앱처럼 씁니다. 데스크톱과 휴대폰에서 주소 표시줄 없는 독립 창으로 열리고 자체 아이콘을 가집니다.

### 2.2 이번 범위에서 제외하는 것

- 대화 도중 모델 변경. CMA는 세션을 만든 뒤 모델을 바꾸지 못합니다(3장). `/model`은 새 세션에 적용합니다.
- 웹 페이지 전체를 가져오는 도구(Claude Code의 WebFetch에 해당). 이 preview에 없고 AgentCore Web Search는 검색 결과의 발췌문을 줍니다.
- Claude Code 기능 중 CMA에 대응하는 것이 없는 것: `!` 셸 모드, `@` 파일 지정, plan 모드, 할 일 목록, 하위 에이전트, hooks, 되돌리기.
- 파일 올리기(첨부), 이미지 입력.
- 서버가 보내는 푸시 알림(Web Push)과 오프라인에서의 대화 보기. 오프라인에서는 앱의 틀과 안내만 보입니다.
- 여러 에이전트(coordinator), memory store, 예약 실행.
- 사용자 지정 도메인. 처음에는 CloudFront 기본 주소를 사용합니다.
- 동작 구조를 단계별로 보여 주는 화면. 5단계 뒤의 후보로 둡니다.
- AWS 블로그 원고와 개인 블로그 글.

### 2.3 실패로 보는 것

- Anthropic의 로고나 `Claude Code`라는 제품명을 앱의 이름과 표지로 써서 공식 제품처럼 보이는 화면. 표시와 조작 방식은 따르고, 이름과 표지는 이 앱의 것을 씁니다.
- public subnet의 Pod, CloudFront를 거치지 않고 접근되는 ALB.
- 저장소, 스택 출력, 로그에 남은 비밀 값(로그인 암호, Seoul API 키, origin 확인 헤더 값).
- 기존 공유 자원의 변경. Seoul MCP 런타임 `seoul_opendata_mcp`, `seoul-workshop-gateway`, `icn-eks-01`의 공용 구성과 다른 네임스페이스는 변경하지 않고, 이 프로젝트의 자원만 추가합니다.
- 계정 ID, ARN, CloudFront 주소 같은 환경 식별자가 들어간 커밋.
- 출처 링크 없이 웹 검색 결과를 쓴 답. AgentCore Web Search의 이용 조건이 출처 표시를 요구합니다.

## 3. 확인한 사실 (2026-12-10)

### 3.1 AWS 문서에서 확인한 것

출처는 Bedrock 사용 설명서의 Claude Managed Agents 장(개요, account-setup, api-reference, tools, s3-folders-and-files, limitations, examples), AgentCore 개발자 가이드의 Web Search Tool과 AgentCore Web Search 문서, What's New 공지입니다.

| 항목 | 내용 |
| --- | --- |
| 상태와 리전 | preview입니다. 서울(`ap-northeast-2`)을 포함한 14개 리전에서 제공합니다. 런타임, ECR 저장소, API 호출이 모두 한 리전에 있어야 합니다. |
| 호출 방법 | `https://bedrock.ap-northeast-2.amazonaws.com/anthropic/v1`에 SigV4(서명 이름 `bedrock`)로 호출합니다. IAM 역할 세션만 호출할 수 있고 IAM 사용자는 403입니다. 헤더 `anthropic-version: 2023-06-01`, `anthropic-beta: managed-agents-2026-04-01`이 필요합니다. |
| 실행 위치 | 에이전트 루프, 모델 호출, 세션 기록은 Bedrock 서비스가 실행합니다. `bash`, `read`, `write`, `edit`, `glob`, `grep`은 내 계정 AgentCore Runtime의 tool runner 컨테이너(ARM64, 세션마다 하나)에서 실행합니다. 이미지는 AWS가 주는 tool runner 번들로 만듭니다. |
| 환경 | environments API가 없습니다. 세션의 `environment_id`에 AgentCore Runtime ARN을 지정합니다. |
| 모델 | 지역 접두사가 있는 추론 프로파일 ID만 받습니다(`global.anthropic.claude-sonnet-5-5`). `claude-sonnet-5-5` 같은 이름과 프로파일 ARN은 거부합니다. |
| 세션별 재정의 | 세션을 만들 때 `agent_with_overrides`로 `model`, `system`, `skills`, `tools`, `mcp_servers`를 바꿉니다. 세션 갱신은 `title`, `metadata`, `tools`, `mcp_servers`만 바꾸고, 모델과 skills는 바꾸지 못합니다. `tools`는 세션이 `running`이 아닐 때만 바꿉니다. |
| MCP | `aws_agentcore_gateway` 항목만 받습니다. URL로 지정하는 MCP 서버는 거부합니다. 서비스가 세션 역할로 서명해 게이트웨이를 호출하고, 세션 역할에 `bedrock-agentcore:InvokeGateway`가 필요합니다. 도구 이름은 `<target>___<tool>`입니다. 호출 정책에 ARN을 넣으면 다른 리전의 게이트웨이도 지정합니다. |
| 웹 검색 | CMA의 내장 `web_search`, `web_fetch`는 이 preview에 없습니다. 문서는 AgentCore Gateway에 Web Search Tool connector를 대상으로 추가하고 그 게이트웨이를 에이전트에 지정하는 방법을 안내합니다(`web-search` 예제). |
| AgentCore Web Search | Amazon이 운영하는 웹 색인을 검색합니다. 게이트웨이 대상인 Web Search Tool connector(`connectorId: "web-search"`, 도구 이름 `WebSearch`)와 코드에서 직접 부르는 `InvokeWebSearch` API 두 형태가 있고 월 무료 검색 횟수를 함께 씁니다. 두 형태 모두 서울에서는 제공되지 않습니다. 제공 리전은 버지니아 북부, 오하이오, 오레곤, 아일랜드, 시드니, 도쿄입니다. 검색 요청은 AWS 안에서 처리됩니다. 결과를 쓰는 답에는 출처와 링크를 표시해야 합니다. |
| Skills | Skills API와 Anthropic 제공 skill은 없습니다. tool runner 안의 폴더(`sandbox_path`)나 S3 폴더(`s3_mount`, 읽기 전용)를 지정합니다. 세션 시작 때 서비스가 각 `SKILL.md`의 front matter를 읽어 모델에 알립니다. `read` 도구가 켜져 있어야 합니다. |
| S3 폴더 | V2 런타임과 `Dockerfile.s3-mounts`로 만든 이미지가 필요합니다. V2에서는 자격 증명에 세션 ID(`aws:AgentCoreRuntimeSourceSid`)가 실려 세션마다 자기 폴더만 쓰게 하는 IAM 정책을 쓸 수 있습니다. mount된 폴더에서는 파일 추가, 전체 교체, 삭제만 되고 이름 변경과 부분 수정은 되지 않습니다. |
| 권한 방식 | 도구마다 `always_allow`, `always_ask`, `auto`를 지정합니다. `always_ask`는 턴을 멈추고(`requires_action`) `user.tool_confirmation`을 기다립니다. `auto`는 Claude 모델이 호출을 검사하며 그만큼 token을 씁니다. |
| 스트리밍 | SSE는 이벤트를 통째로 보냅니다. `event_deltas[]=agent.message`로 열면 작성 중인 글자를 `event_start`, `event_delta`로 먼저 보냅니다(누락될 수 있음). 추론 내용은 보내지 않습니다. 15초마다 주석 줄을 보내고, 이벤트가 10분 없으면 스트림을 닫습니다. |
| 컨테이너 수명 | 유휴 900초 뒤 컨테이너가 교체될 수 있고 `/mnt/workspace`의 파일은 사라집니다. 시작 후 최대 8시간입니다. `bash`는 컨테이너 안에서 격리 없이 실행되고 tool runner 역할의 자격 증명을 읽을 수 있습니다. |
| 제공하지 않는 것 | vaults, files API, outcomes, webhooks, 예약 실행, 세션 예산. 프로젝트 안의 사용자별 격리도 없습니다. |
| 한도 | 계정과 리전 기준 분당 세션 생성 60회, 이벤트 전송 60회, 읽기 600회입니다. 요청 본문은 2 MiB까지입니다. 생성 요청은 멱등하지 않습니다. |
| 요금 | preview 동안 CMA 기능 요금은 없습니다. 모델 사용량, AgentCore Runtime 사용 시간, S3, ECR, CloudWatch Logs 요금이 나옵니다. 웹 검색은 월 무료 횟수를 넘으면 검색마다 요금이 나옵니다. |

### 3.2 이 계정에서 확인한 것 (읽기 전용 조회)

- 서울 리전에 `global.anthropic.claude-opus-5-5`, `global.anthropic.claude-sonnet-5-5`, `global.anthropic.claude-haiku-5-5`가 모두 `ACTIVE`입니다.
- 서울 리전에 CMA용 런타임(`cma_tool_runner`)은 아직 없습니다.
- Seoul MCP 런타임 `seoul_opendata_mcp`가 `READY`입니다. 런타임 설정을 읽어 보니 authorizer가 없고(IAM 서명 호출을 받는 구성), 프로토콜은 MCP, 네트워크 방식은 PUBLIC입니다. 환경 변수에는 Seoul API 키가 있어 조회에서 제외했습니다. 저장소 런북의 확인 절차는 `Authorization: Bearer` 토큰으로 호출하게 적혀 있어 실제 구성과 다릅니다(15장 7번).
- 개발 서버 역할에는 `AdministratorAccess`가 연결되어 있고 권한 경계는 없습니다.
- `seoul-workshop-gateway`는 authorizer가 `NONE`이고 공용 코드를 인터셉터로 확인하는 워크숍 전용 구성입니다. 대상 정의는 `McpServer` 엔드포인트와 `GATEWAY_IAM_ROLE` 조합입니다(`seoul-opendata-mcp/infra/seoul-workshop.yaml`).
- `icn-eks-01`은 1.37, `ACTIVE`, API 엔드포인트는 private 전용입니다. `eks-pod-identity-agent`와 AWS Load Balancer Controller가 있습니다.
- 같은 클러스터의 aws-news는 CloudFormation 두 개(`private.yaml`, `publish.yaml`)와 Kubernetes manifest로 배포합니다. Ingress가 내부 ALB(HTTP 80, target type ip)를 만들고, ALB 보안 그룹은 CloudFront VPC origin 서비스 관리 보안 그룹만 허용하고, CloudFront는 VPC origin(`http-only`)으로 연결합니다. Pod는 `arm64`, Karpenter `general` 노드풀에 배치합니다.

## 4. 구성

```mermaid
flowchart LR
  U["브라우저"] --> CF["CloudFront"]
  CF -->|"VPC origin, HTTP 80"| ALB["내부 ALB<br/>private subnet"]
  ALB --> POD["cma-desk-web Pod<br/>icn-eks-01, private subnet"]
  POD -->|"SigV4, Pod Identity"| CMA["Claude Managed Agents API<br/>bedrock.ap-northeast-2"]
  CMA -->|"global 추론 프로파일"| M["Opus 5.5, Sonnet 5.5, Haiku 5.5"]
  CMA -->|"내장 도구 호출"| RUN["AgentCore Runtime V2<br/>tool runner 컨테이너"]
  CMA -->|"InvokeGateway"| GW["AgentCore Gateway (서울)<br/>AWS_IAM"]
  GW --> MCP["seoul_opendata_mcp<br/>기존 런타임"]
  CMA -->|"InvokeGateway"| GWT["AgentCore Gateway (도쿄)<br/>AWS_IAM"]
  GWT --> WS["Web Search Tool connector"]
  RUN --> S3["S3<br/>skills/, outputs/"]
  POD --> DDB["DynamoDB<br/>세션 소유자"]
  POD --> S3
  POD --> COG["Cognito"]
```

| 구성 요소 | 역할 | 새로 만드는지 |
| --- | --- | --- |
| CloudFront 배포 | 유일한 외부 진입점입니다. 정적 파일은 캐시하고 `/api/*`와 SSE는 캐시하지 않습니다. | 새로 만듦 |
| VPC origin과 내부 ALB | ALB는 `icn-eks-01` VPC의 private subnet에 둡니다. 보안 그룹은 CloudFront VPC origin 서비스 관리 보안 그룹만 허용합니다. 리스너 규칙은 origin 확인 헤더가 있는 요청만 전달하고 나머지는 403입니다. | 새로 만듦 |
| `cma-desk-web` Pod | Node.js 웹 서버입니다. 화면을 제공하고, 로그인을 확인하고, CMA API를 호출하고, 이벤트 스트림을 SSE로 전달합니다. 네임스페이스 `cma-desk`, 복제 2개입니다. | 새로 만듦 |
| CMA 에이전트 | 이름 `cma-desk`. 시스템 프롬프트, 도구, MCP 서버 둘, skills 폴더를 정의합니다. | 새로 만듦 |
| AgentCore Runtime V2 | 이름 `cma_desk_runner`. tool runner 이미지로 세션마다 컨테이너 하나를 실행합니다. | 새로 만듦 |
| AgentCore Gateway (서울) | 이름 `cma-desk-seoul`. authorizer `AWS_IAM`, 대상은 기존 Seoul MCP 런타임입니다. | 새로 만듦 |
| AgentCore Gateway (도쿄) | 이름 `cma-desk-web-search`. authorizer `AWS_IAM`, 대상은 Web Search Tool connector입니다. | 새로 만듦 |
| Seoul MCP 런타임 | `seoul_opendata_mcp`. 변경하지 않습니다. | 기존 |
| S3 버킷 | `skills/`는 Skill 폴더, `outputs/<세션 ID>/`는 세션 산출물입니다. | 새로 만듦 |
| DynamoDB 테이블 | 사용자와 세션 ID의 대응, 제목, 모델, 권한 방식을 저장합니다. 대화 내용은 저장하지 않습니다. | 새로 만듦 |
| Cognito 사용자 풀 | 가입을 끈 사용자 풀과 앱 클라이언트입니다. | 새로 만듦 |
| EKS 클러스터 | `icn-eks-01`. 네임스페이스와 그 안의 자원만 추가합니다. | 기존 |

웹 검색 게이트웨이만 도쿄(`ap-northeast-1`)에 두고 나머지 자원은 모두 서울(`ap-northeast-2`)에 둡니다. 서울 밖에서 처리되는 것은 두 가지입니다. 모델 추론은 `global.` 프로파일을 쓰므로 다른 상용 리전에서 처리될 수 있고, 웹 검색어는 도쿄 리전으로 전달됩니다. `/status` 화면과 문서에 이 사실을 적습니다.

## 5. 접근 방식

요청이 구성 요소를 대부분 정했으므로 큰 갈림은 하나뿐이고, 나머지는 그 안의 선택입니다.

**A. 웹 서버가 CMA API를 직접 호출하고, 에이전트 하나에 세션별 재정의를 적용 (선택)**
에이전트 정의를 하나만 유지합니다. 모델은 세션을 만들 때 재정의하고, 권한 방식은 세션의 `tools`를 바꿔 적용합니다. 설정이 한 곳에 있어 세 모델의 동작이 어긋나지 않습니다. 호출 역할에 추론 프로파일 세 개의 재정의 권한이 필요합니다.

**B. 모델마다 에이전트를 하나씩 만듦**
재정의 권한이 필요 없고 IAM이 단순합니다. 시스템 프롬프트나 도구를 바꿀 때마다 세 정의를 함께 고쳐야 하고, 권한 방식까지 조합하면 정의가 아홉 개가 됩니다.

**C. tool runner를 EKS Pod에서 직접 실행 (self-hosted)**
AgentCore Runtime 없이 동작합니다. S3 폴더 mount가 되지 않아 Skill을 이미지에 넣어야 하고, 요청의 "AgentCore Runtime V2" 조건과 맞지 않습니다.

A를 선택한 이유는 요청 조건(AgentCore Runtime V2, 화면의 모델 선택)을 그대로 만족하고 유지할 정의가 하나이기 때문입니다. 에이전트 루프를 직접 실행하는 방식(Claude Agent SDK를 Pod에서 실행)은 CMA가 아니므로 검토에서 제외했습니다.

웹 검색을 연결하는 방법은 10.2에서 따로 비교합니다.

## 6. 화면

### 6.1 틀과 대화 영역

앱의 틀은 Claude Code 앱처럼 왼쪽에 세션 목록, 가운데에 대화, 오른쪽에 접을 수 있는 보조 창(산출물 파일, Skills, MCP)을 둡니다. 가운데 대화 영역은 Claude Code 터미널 화면을 그대로 옮깁니다.

```
+---------------------+------------------------------------------------------------------+
| CMA Desk            | ╭──────────────────────────────────────────────────────────────╮ |
| + New session       | │ CMA Desk   Claude Managed Agents on Amazon Bedrock           │ |
|                     | │ /help for help   model: Sonnet 5.5   cwd: /mnt/workspace     │ |
| Today               | ╰──────────────────────────────────────────────────────────────╯ |
|  성수동 주말 나들이 |                                                                  |
|  강남역 도착 정보   | > 이번 주말 성수동 혼잡도와 팝업 행사를 알려줘                   |
| Yesterday           |                                                                  |
|  부동산 추세 보고서 | ● seoul - get_crowd (MCP)(place: "성수카페거리")                 |
|                     |   ⎿  {"level":"붐빔","updated":"14:20"}                          |
|                     |      … +12 lines (ctrl+o to expand)                              |
|                     |                                                                  |
|                     | ● web - WebSearch (MCP)(query: "성수동 팝업 12월")               |
|                     |   ⎿  5 results                                                   |
|                     |                                                                  |
|                     | ● 토요일 오후 2시 이후가 가장 붐빕니다. ...                      |
|                     |                                                                  |
|                     | ╭──────────────────────────────────────────────────────────────╮ |
|                     | │ Bash command                                                 │ |
|                     | │   python3 chart.py                                           │ |
|                     | │ Do you want to proceed?                                      │ |
|                     | │ ❯ 1. Yes                                                     │ |
|                     | │   2. Yes, and don't ask again for Bash in this session       │ |
|                     | │   3. No, and tell the agent what to do differently (esc)     │ |
|                     | ╰──────────────────────────────────────────────────────────────╯ |
|                     |                                                                  |
|                     | ✶ Working… (12s · 1.2k tokens · esc to interrupt)                |
|                     | ╭──────────────────────────────────────────────────────────────╮ |
|                     | │ >                                                            │ |
|                     | ╰──────────────────────────────────────────────────────────────╯ |
| 로그인 사용자       |   ? for shortcuts            Sonnet 5.5 · ask permissions (⇧⇥)   |
+---------------------+------------------------------------------------------------------+
```

- 대화 영역은 고정폭 글꼴과 터미널 색을 씁니다. 다크가 기본이고 라이트 테마를 함께 둡니다.
- 에이전트의 글은 Markdown을 터미널 방식으로 그립니다(굵은 제목, 코드 블록, 표, 링크).
- 도구 결과는 처음 몇 줄만 보이고 클릭이나 Ctrl+O로 펼칩니다.
- 페이지는 화면 폭 전체를 쓰고 문단 폭을 `ch`나 `em`으로 제한하지 않습니다. 좁은 화면에서는 세션 목록과 보조 창을 접습니다.

### 6.2 Claude Code의 조작과 CMA 동작의 대응

| Claude Code의 조작 | 이 화면 | CMA 동작 |
| --- | --- | --- |
| 프롬프트 `>`에 입력, Enter | 같습니다. Shift+Enter는 줄바꿈, 위쪽 화살표는 이전 입력입니다. | `user.message` |
| Esc로 중단 | 같습니다. | `user.interrupt` |
| `● 도구(인자)`와 `⎿ 결과` | 같습니다. MCP 도구는 `서버 - 도구 (MCP)(인자)`로 씁니다. | `agent.tool_use`, `agent.mcp_tool_use`와 그 결과 이벤트 |
| 진행 표시 줄 | 경과 시간, token 수, `esc to interrupt`를 보여 줍니다. | `session.status_running`, `agent.thinking`, `span.model_request_end` |
| 권한 확인 1, 2, 3 | 숫자 키와 화살표로 고릅니다. 1은 허용, 2는 이 세션에서 그 도구를 다시 묻지 않음, 3은 거부하고 이유를 입력합니다. | 1과 3은 `user.tool_confirmation`. 2는 세션 갱신으로 그 도구를 `always_allow`로 바꾼 뒤 허용 |
| Shift+Tab으로 권한 모드 전환 | ask permissions, auto mode, bypass permissions 순서로 바뀝니다. | 세션 갱신(`tools`). 턴 사이에만 됩니다. |
| `/model` | 모델 목록을 보여 주고, 고르면 그 모델로 새 세션을 엽니다. 세션 중에 바꾸지 못한다는 안내를 함께 보여 줍니다. | 세션 생성의 모델 재정의 |
| `/clear` | 새 세션을 엽니다. | 세션 생성 |
| `/resume` | 세션 목록에서 고릅니다. 왼쪽 목록과 같은 내용입니다. | 이벤트 목록으로 대화를 다시 그림 |
| `/mcp`, `/skills` | 연결된 MCP 서버와 도구, 사용할 수 있는 Skills를 보여 줍니다. | 에이전트 정의와 S3 `skills/` |
| `/<skill 이름> 인자` | 그 Skill을 쓰라는 메시지로 바꿔 보냅니다. | `user.message` |
| `/usage`, `/status`, `/help` | token 합계, 모델과 리전과 권한 모드, 명령과 단축키 목록을 보여 줍니다. | 세션 정보 |

화면 문구는 Claude Code의 영어 문구를 따르고, 한국어로 바꾸는 설정을 둡니다. 에이전트의 답은 한국어입니다.

### 6.3 디자인 규칙

- 표시 방식(기호, 상자, 문구의 형태, 단축키)은 Claude Code를 따릅니다. 앱 이름, 시작 상자의 문구, 표지는 이 앱의 것을 쓰고 Anthropic 로고는 쓰지 않습니다. 시작 상자에 "Claude Managed Agents on Amazon Bedrock"이라고 적어 무엇으로 동작하는지 밝힙니다.
- 틀(세션 목록, 보조 창)의 상자는 채움과 가는 테두리 하나로 구분합니다. 옆면 강조 막대, 한쪽만 굵은 테두리 카드, 알약형 배지를 쓰지 않습니다.
- 고정폭 글꼴은 한글 폭이 맞는 글꼴을 함께 제공하고 라이선스 파일을 포함합니다.
- 실제 CMA 없이 고정된 이벤트로 화면을 보여 주는 샘플 모드를 둡니다(bma-openai의 `DATA_MODE=sample`과 같은 용도). 3단계 초반에 샘플 모드 화면을 캡처해 모습을 먼저 확인받습니다.
- 구현 때 frontend-design과 `my-plugins:ui-deslop` 점검을 거치고, 1280px과 390px 화면 캡처로 확인합니다.

### 6.4 이벤트와 화면의 대응

| CMA 이벤트 | 화면 |
| --- | --- |
| `user.message` | `> ` 뒤의 사용자 입력 |
| `agent.message`와 `event_delta` | `●` 뒤의 에이전트 글. delta로 먼저 그리고, 완성된 이벤트가 오면 그 내용으로 바꿉니다. |
| `agent.thinking` | 진행 표시 줄의 `Thinking…` |
| `agent.tool_use`, `user.tool_result`, `agent.tool_result` | 내장 도구 실행 줄과 `⎿` 결과. `tool_use_id`로 짝을 맞춥니다. |
| `agent.mcp_tool_use`, `agent.mcp_tool_result` | MCP 도구 실행 줄과 결과. 웹 검색 결과는 제목과 링크 목록으로 보여 줍니다. |
| `session.status_idle`의 `requires_action` | 권한 확인 상자. `stop_reason.event_ids`의 호출을 하나씩 묻습니다. |
| `session.status_running`, `session.status_idle` | 진행 표시 줄을 보이거나 감춥니다. |
| `session.status_idle`의 `stop_details` | 모델이 답을 거절했다는 안내 줄 |
| `session.error` | 오류 줄. `retry_status`에 따라 다시 시도 중, 다시 보내기 안내, 세션 종료를 구분합니다. |
| `span.model_request_end` | token 합계 |
| 모르는 이벤트 유형 | 무시합니다. |

### 6.5 앱처럼 쓰기 (PWA)

- 설치: web app manifest(`display: standalone`, 시작 주소 `/`)와 service worker를 제공해 Chrome, Edge, Android에서 설치하고, iOS에서는 홈 화면에 추가합니다. 설치할 수 있을 때 `/help`와 세션 목록 아래에 설치 항목을 보여 줍니다.
- 아이콘: 이 앱의 것을 씁니다(터미널 프롬프트 모양). 192px, 512px, maskable 512px, iOS용 180px PNG를 둡니다.
- 독립 창: 주소 표시줄 없이 열리므로 새 세션, 세션 전환, 설정, 로그아웃을 모두 화면 안에서 합니다. 휴대폰에서는 세션 목록과 보조 창이 서랍으로 열리고, 화면 키보드가 올라와도 프롬프트 상자가 보이도록 합니다. 안전 영역(노치)을 피합니다.
- service worker: 앱의 틀(HTML, JS, CSS, 글꼴, 아이콘)만 캐시합니다. `/api/*`와 `/auth/*`와 SSE는 가로채지 않고 대화 내용은 캐시에 저장하지 않습니다. 오프라인에서는 틀과 "오프라인" 안내만 보입니다.
- 새 버전: 배포 뒤에 설치된 앱이 옛 화면에 머물지 않도록, 새 service worker가 준비되면 "새 버전" 안내와 다시 열기 항목을 보여 줍니다. `sw.js`와 manifest는 캐시하지 않게 응답합니다.
- 알림: 앱이 뒤에 있을 때 권한 확인이 필요하거나 턴이 끝나면 알림을 보냅니다. 사용자가 켠 경우에만 동작하고(`/notifications`), 앱이 열려 있는 동안에만 옵니다. 권한 확인이 대기 중이면 앱 아이콘에 배지를 표시합니다.
- 로그인: 독립 창에서도 Cognito 로그인 화면으로 이동했다가 돌아옵니다. 정적 파일(틀, manifest, service worker, 아이콘)은 로그인 없이 제공하고 `/api/*`만 로그인을 요구합니다.

## 7. 웹 서버

Node.js 24(ESM) 서버와 React 19 화면을 esbuild로 묶어 컨테이너 이미지 하나로 만듭니다. bma-openai의 `web/` 구성을 따릅니다.

### 7.1 API

| 경로 | 동작 |
| --- | --- |
| `GET /healthz` | ALB 상태 확인. 로그인 없이 응답합니다. |
| `GET /`, `/assets/*`, `/icons/*`, `/manifest.webmanifest`, `/sw.js` | 앱의 틀과 PWA 파일. 로그인 없이 응답합니다. `sw.js`와 manifest는 `Cache-Control: no-cache`입니다. |
| `GET /auth/login`, `GET /auth/callback`, `POST /auth/logout` | Cognito 로그인(authorization code)과 세션 쿠키 발급, 삭제 |
| `GET /api/me` | 로그인 사용자 |
| `GET /api/config` | 모델 목록, 권한 모드, Skills 목록, MCP 서버와 도구 이름 |
| `GET /api/sessions` | 내 세션 목록(DynamoDB) |
| `POST /api/sessions` | 모델과 권한 모드를 받아 CMA 세션을 만들고 소유자를 기록합니다. |
| `GET /api/sessions/:id/events` | CMA 이벤트 목록. 대화를 다시 그릴 때 씁니다. |
| `GET /api/sessions/:id/stream` | CMA 이벤트 스트림을 SSE로 전달합니다. |
| `POST /api/sessions/:id/messages` | `user.message`를 보냅니다. |
| `POST /api/sessions/:id/confirm` | `user.tool_confirmation`(허용, 거부, 거부 이유)을 보냅니다. "다시 묻지 않음"이면 세션 갱신을 먼저 합니다. |
| `POST /api/sessions/:id/interrupt` | `user.interrupt`를 보냅니다. |
| `POST /api/sessions/:id/mode` | 세션의 `tools`를 바꿔 권한 모드를 바꿉니다. 실행 중이면 409입니다. |
| `DELETE /api/sessions/:id` | CMA 세션과 이벤트를 삭제하고 기록을 지웁니다. 실행 중이면 먼저 중단합니다. |
| `GET /api/sessions/:id/files`, `GET /api/sessions/:id/files/*` | `outputs/<세션 ID>/`의 파일 목록과 내려받기 |

### 7.2 규칙

- `/api/sessions/:id`로 시작하는 모든 경로는 DynamoDB에서 로그인 사용자가 그 세션의 소유자인지 먼저 확인합니다. CMA에는 사용자별 격리가 없으므로 이 확인이 유일한 경계입니다.
- 화면은 스트림을 먼저 열고 메시지를 보냅니다. 스트림이 끊기면 이벤트 목록으로 빠진 부분을 채우고 다시 엽니다.
- SSE에는 10초마다 주석 줄을 보냅니다. CloudFront origin 응답 대기 시간은 60초, ALB 유휴 시간은 120초로 설정합니다. 응답을 버퍼링하지 않습니다.
- CMA의 생성과 전송 요청은 멱등하지 않으므로 그 요청에는 SDK의 자동 재시도를 끕니다.
- 사용자마다 하루에 만드는 세션 수에 상한을 둡니다(설정 값, 기본 30개). 화면에 제공하는 모델과 권한 모드도 설정 값으로 줄일 수 있게 합니다. CMA에 세션 예산 기능이 없으므로 이것이 웹 서버가 하는 사용량 제한의 전부입니다.
- CMA 호출은 Anthropic TypeScript SDK를 씁니다. 자격 증명은 Pod Identity의 역할 세션입니다(15장 3번).
- 오류 응답은 `{ "error": "<코드>" }` 형태의 고정된 코드로 돌려주고 AWS 오류 원문은 전달하지 않습니다.
- 로그는 JSON 객체로 남기고 헤더, 메시지 본문, 도구 결과, 쿠키는 남기지 않습니다.
- 보안 헤더(CSP `default-src 'self'` 기준, `worker-src 'self'`와 `manifest-src 'self'` 포함)를 붙입니다.

## 8. 에이전트

### 8.1 정의

에이전트는 배포 스크립트가 한 번 만들고 ID를 SSM Parameter Store에 저장합니다. 웹 서버는 요청 처리 중에 에이전트를 만들지 않습니다.

```json
{
  "name": "cma-desk",
  "model": "global.anthropic.claude-sonnet-5-5",
  "execution_identity": { "type": "aws_role", "role_arn": "<세션 역할 ARN>" },
  "system": "<8.2의 시스템 프롬프트>",
  "mcp_servers": [
    { "type": "aws_agentcore_gateway", "name": "seoul", "gateway_arn": "<서울 게이트웨이 ARN>" },
    { "type": "aws_agentcore_gateway", "name": "web", "gateway_arn": "<도쿄 게이트웨이 ARN>" }
  ],
  "tools": [
    { "type": "agent_toolset_20260401", "...": "8.3의 권한 모드" },
    { "type": "mcp_toolset", "mcp_server_name": "seoul",
      "default_config": { "permission_policy": { "type": "always_allow" } } },
    { "type": "mcp_toolset", "mcp_server_name": "web", "...": "8.3의 권한 모드" }
  ],
  "skills": [
    { "type": "s3_mount", "s3_uri": "s3://<버킷>/skills/", "region": "ap-northeast-2", "mount_path": "/mnt/skills" }
  ]
}
```

세션은 다음과 같이 만듭니다.

```json
{
  "agent": {
    "type": "agent_with_overrides",
    "id": "<에이전트 ID>",
    "model": "global.anthropic.claude-opus-5-5",
    "tools": ["<선택한 권한 모드의 tools>"]
  },
  "environment_id": "<런타임 ARN>",
  "title": "<첫 메시지 앞부분>",
  "resources": [
    { "type": "s3_mount", "s3_uri": "s3://<버킷>/outputs/{session_id}/", "region": "ap-northeast-2",
      "mount_path": "/mnt/outputs", "mount_as": "read_write", "is_output": true }
  ]
}
```

### 8.2 시스템 프롬프트의 내용

- 한국어로 답합니다.
- 서울 데이터 질문에는 `seoul` MCP 도구를 사용하고, 조회 시각과 출처를 답에 적습니다. 조회하지 않은 값을 지어내지 않습니다.
- 최신 정보나 서울 데이터 밖의 사실이 필요하면 `web` 검색 도구를 사용합니다. 검색 결과를 쓴 문장에는 결과의 제목과 링크를 출처로 남깁니다. 검색 요청에는 국가 `KR`을 지정합니다.
- 사용자에게 줄 파일은 작업 폴더에서 만든 뒤 `/mnt/outputs`로 복사합니다(mount 폴더의 제약 때문).
- `/mnt/workspace`의 파일은 세션이 오래 쉬면 사라진다는 점을 압니다.
- 문구는 구현 때 작성하고 실제 세션으로 확인합니다.

### 8.3 권한 모드

| 화면 이름 | `bash`, `write`, `edit` | `read`, `glob`, `grep` | `seoul` MCP 도구 | `web` 검색 도구 |
| --- | --- | --- | --- | --- |
| ask permissions (기본) | `always_ask` | `always_allow` | `always_allow` | `always_ask` |
| auto mode | `auto` | `always_allow` | `always_allow` | `always_allow` |
| bypass permissions | `always_allow` | `always_allow` | `always_allow` | `always_allow` |

Seoul MCP 도구는 조회 전용이므로 항상 허용합니다. 웹 검색은 검색어가 외부 색인으로 나가고 무료 횟수 뒤에는 요금이 나오므로 기본 모드에서는 Claude Code처럼 처음에 묻습니다. 권한 확인의 2번을 고르면 그 세션에서는 다시 묻지 않습니다. auto mode는 검사에 모델 token을 더 쓴다는 점을 `/help`에 적습니다.

### 8.4 모델

| 화면 이름 | 모델 ID |
| --- | --- |
| Opus 5.5 | `global.anthropic.claude-opus-5-5` |
| Sonnet 5.5 (기본) | `global.anthropic.claude-sonnet-5-5` |
| Haiku 5.5 | `global.anthropic.claude-haiku-5-5` |

모델은 세션을 만들 때 정해지고 그 세션 동안 유지됩니다. effort는 지정하지 않고 모델 기본값을 씁니다.

## 9. 도구 실행 환경

- AgentCore Runtime `cma_desk_runner`: 플랫폼 버전 V2(명시), 프로토콜 HTTP, 유휴 시간 900초.
- 이미지: AWS tool runner 번들의 `Dockerfile.s3-mounts`를 바탕으로 Python 3, pandas, matplotlib, 한글 글꼴, curl, jq, ripgrep을 추가합니다. ARM64로 만들어 ECR 저장소 `cma-desk-runner`에 변경할 수 없는 태그로 올립니다.
- 네트워크 방식은 PUBLIC입니다. tool runner가 Bedrock 엔드포인트로 나가는 연결만 필요합니다. VPC 방식은 보안을 더 높일 때의 선택지로 남깁니다(16장).
- tool runner 역할은 ECR pull, 로그 쓰기, 세션 연결(`bedrock:CreateAnthropicSessionConnection`), 자기 세션의 `outputs/<세션 ID>/` 읽기와 쓰기, `skills/` 읽기만 가집니다. 이 역할의 권한은 로그인한 사용자가 `bash`로 쓸 수 있는 권한이므로 더 넣지 않습니다.
- `/mnt/workspace`는 임시 공간입니다. 보조 창의 파일 영역에 "`/mnt/outputs`에 저장한 파일만 남습니다"라고 적습니다.

## 10. MCP 연결

### 10.1 Seoul MCP

- 새 게이트웨이 `cma-desk-seoul`(서울): 프로토콜 MCP, authorizer `AWS_IAM`.
- 대상 `seoul`: 기존 런타임 `seoul_opendata_mcp`의 호출 주소(`qualifier=DEFAULT`)를 `McpServer` 엔드포인트로 지정하고 자격 증명은 `GATEWAY_IAM_ROLE`입니다. 워크숍 게이트웨이의 대상 정의와 같은 형태입니다.
- 게이트웨이 역할에는 그 런타임의 `bedrock-agentcore:InvokeAgentRuntime`만 줍니다.
- 에이전트에서 도구 이름은 `seoul___<도구 이름>`입니다.
- 기존 런타임을 그대로 쓰므로 Seoul API 키를 이 프로젝트가 읽거나 보관하지 않습니다. 하루 호출 한도(키당 1,000회)와 캐시는 기존 사용자와 함께 씁니다.
- 기존 런타임은 authorizer가 없어 IAM 서명 호출을 받는 구성이므로 이 연결이 될 것으로 봅니다. 게이트웨이의 MCP 서버 대상으로 실제로 호출되는지는 1단계에서 확인합니다(15장 2번).
- 연결이 되지 않을 때의 방법은 두 가지이고 사용자가 정합니다(18장 1번).
  - 같은 ECR 이미지로 이 프로젝트 전용 런타임을 만듭니다. 스크립트가 기존 런타임의 환경 변수를 화면과 로그에 출력하지 않고 새 런타임으로 복사해야 하므로 키를 다루는 승인이 필요합니다. 하루 호출 한도는 같은 키를 쓰므로 여전히 함께 씁니다.
  - 워크숍용 런타임 `seoul_workshop_mcp`(V2, 게이트웨이 역할의 IAM 호출을 받는 구성)를 대상으로 씁니다. 키를 다루지 않지만 워크숍 자원의 수명에 의존합니다.

### 10.2 웹 검색

AgentCore Web Search는 서울에서 제공되지 않으므로 가장 가까운 도쿄 리전의 것을 씁니다. 연결 방법은 세 가지를 비교했습니다.

| 방법 | 내용 | 장단점 |
| --- | --- | --- |
| 가. 도쿄 게이트웨이의 Web Search Tool connector (선택) | 도쿄에 게이트웨이를 만들고 connector(`web-search`)를 대상으로 추가합니다. 서울의 에이전트가 그 게이트웨이를 `mcp_servers`에 지정합니다. | 작성할 코드가 없고 CMA 문서가 안내하는 방법입니다. 대상에 제외 도메인 목록을 둘 수 있습니다. 다른 리전의 게이트웨이를 지정하는 동작은 문서로만 확인했습니다(15장 11번). |
| 나. 서울 게이트웨이의 Lambda 대상이 `InvokeWebSearch` API를 호출 | Lambda 함수가 도쿄의 Web Search API를 부르고 결과를 돌려줍니다. | 게이트웨이가 서울 하나로 끝나고 API를 직접 씁니다. Lambda 함수와 그 도구 정의를 만들고 유지해야 합니다. |
| 다. 웹 서버가 custom tool로 `InvokeWebSearch` API를 호출 | 에이전트가 custom tool을 부르면 웹 서버가 API를 호출해 결과를 돌려줍니다. | 게이트웨이가 필요 없습니다. 브라우저가 닫혀 있으면 턴이 멈추므로 서버가 실행 중인 세션을 계속 지켜봐야 합니다. |

가를 선택했습니다. 가가 다른 리전 게이트웨이 지정에서 막히면 나로 바꿉니다. 요청의 표현은 "Web Search API"였는데, connector와 API는 같은 색인과 같은 무료 횟수를 쓰고 호출 형태만 다릅니다. API를 직접 호출하는 형태가 필요하면 나로 정하면 됩니다.

- 새 게이트웨이 `cma-desk-web-search`(도쿄): 프로토콜 MCP, authorizer `AWS_IAM`, 의미 검색 끔.
- 대상 `web`: connector `web-search`, 버전은 기본값입니다. 에이전트에서 도구 이름은 `web___WebSearch`입니다.
- 세션 역할에 두 게이트웨이의 `bedrock-agentcore:InvokeGateway`를 줍니다.
- 검색어는 200자까지, 결과는 기본 10개입니다. 결과마다 발췌문, 제목, URL, 게시일이 옵니다.
- 답과 화면에 출처 링크를 남깁니다(8.2, 6.4).

## 11. Skills

- 저장소의 `skills/<이름>/SKILL.md`가 원본이고, 동기화 스크립트가 S3 `skills/`로 올립니다. 에이전트는 `/mnt/skills`에서 읽습니다.
- Skill을 추가하거나 고치면 S3에 올리는 것으로 끝나고, 다음에 시작하는 세션부터 적용됩니다. 이미지와 에이전트 정의는 바꾸지 않습니다.
- mount 폴더의 스크립트는 직접 실행되지 않으므로 SKILL.md는 `python3 /mnt/skills/<이름>/<파일>` 형태로 부르게 씁니다.
- 처음 넣는 Skill 세 개(작성자의 제안):

| 이름 | 하는 일 |
| --- | --- |
| `seoul-briefing` | 지역이나 역 이름을 받아 날씨, 대기, 혼잡도, 도착 정보를 조회해 짧은 브리핑을 씁니다. |
| `seoul-report` | 조회와 검색 결과를 정해진 구성의 Markdown, HTML 보고서 파일로 만들어 `/mnt/outputs`에 저장합니다. |
| `seoul-chart` | 조회한 표를 CSV로 저장하고 Python으로 집계해 PNG 차트를 만듭니다. |

- 슬래시 메뉴와 `/skills`는 S3 `skills/`의 front matter(이름, 설명)를 읽어 보여 줍니다.

## 12. 권한과 보안

| 역할 | 누가 쓰는지 | 권한 |
| --- | --- | --- |
| 웹 서버 역할 | `cma-desk-web` Pod (Pod Identity) | 프로젝트의 CMA 작업(`bedrock:*Anthropic*`), `CreateAnthropicSessionConnection` 거부, 이 런타임과 세 추론 프로파일과 `outputs/sesn_01*/` 폴더에 대한 세션 생성, 두 게이트웨이에 대한 세션 생성과 갱신, DynamoDB 테이블, S3 `outputs/` 읽기와 `skills/` 목록, SSM 파라미터 읽기, 로그인 설정 비밀 읽기 |
| 세션 역할 | Bedrock 서비스가 세션마다 assume | 세 추론 프로파일의 모델 호출, 이 런타임의 `InvokeAgentRuntime`, `StopRuntimeSession`, `GetAgentRuntime`, 두 게이트웨이의 `InvokeGateway`. 태그 `ManagedAgentsExecutionRole=enabled` |
| tool runner 역할 | 런타임 컨테이너 | 9장 |
| 서울 게이트웨이 역할 | 게이트웨이 | 10.1 |
| 도쿄 게이트웨이 역할 | 게이트웨이 | Web Search Tool connector 문서가 정한 서비스 역할 권한 |
| 배포 주체 | 개발 서버의 역할 | 스택 배포, 에이전트 생성과 갱신, 세션 역할 전달(`iam:PassRole`). 권한이 부족한 작업이 나오면 역할을 변경하지 않고 멈춘 뒤 사용자에게 알립니다. |

- 로그인: Cognito 사용자 풀(가입 끔)의 hosted UI를 쓰고, 웹 서버가 ID token을 검증한 뒤 `HttpOnly`, `Secure`, `SameSite=Lax` 쿠키를 발급합니다. 사용자는 스크립트로 만들고 암호는 터미널에서 입력받습니다. 암호는 코드, 스택, 문서, 메모리에 남기지 않습니다.
- ALB: 보안 그룹은 CloudFront VPC origin 서비스 관리 보안 그룹만 허용합니다. origin 확인 헤더 값은 Secrets Manager에서 만들고 CloudFront와 리스너 규칙만 압니다.
- 프롬프트 주입: 웹 검색 결과의 발췌문은 외부 내용이므로 에이전트를 조종하려는 문장이 섞일 수 있습니다. 기본 모드에서 `bash`, `write`, `edit`가 확인을 거치는 것이 그 방어입니다. tool runner의 네트워크는 열려 있으므로 `bash`로 외부에 접속할 수 있습니다. 로그인한 사용자가 신뢰할 수 있는 사람이라는 전제의 시연 환경입니다.
- 데이터 보존: 대화는 CMA 서비스가 세션을 삭제할 때까지 보관합니다. 화면의 삭제는 CMA 세션과 이벤트를 지웁니다. S3 `outputs/`는 7일 뒤 만료됩니다.
- Bedrock 프로젝트는 `default`를 씁니다.
- 사용자: 작성자와 작성자가 만든 소수의 시연용 계정으로 가정했습니다(작성자의 가정, 18장 2번). 사용자별 하루 세션 수 상한과 모델, 권한 모드 제공 범위 설정(7.2)이 사용량을 제한합니다. 외부 참석자에게 계정을 주는 경우에는 bypass permissions를 끄고 세션 수 상한을 낮춥니다.
- 운영 기간: 자동 삭제는 없습니다. 정리 스크립트는 사용자가 정한 때에 실행합니다.

## 13. 저장소와 배포

### 13.1 저장소 구성

```
web/        Node.js 서버, React 화면(web/ui), 테스트(node --test)
runner/     tool runner 이미지 Dockerfile과 빌드 스크립트 (AWS 번들은 내려받아 쓰고 커밋하지 않음)
skills/     Skill 폴더 원본
agent/      에이전트 정의(시스템 프롬프트, 도구, 권한 모드)와 동기화 스크립트
infra/      CloudFormation 템플릿과 Kubernetes manifest
scripts/    배포, 사용자 생성, 스모크, 정리 스크립트
docs/       설계, 계획, 아키텍처, 런북, 검증 기록
```

### 13.2 스택과 순서

1. `cma-desk-core`(서울): ECR 저장소 둘, S3 버킷, DynamoDB 테이블, 역할, 서울 게이트웨이와 대상, Cognito, origin 확인 비밀, Pod Identity 연결.
2. `cma-desk-web-search`(도쿄): 게이트웨이, 그 역할, Web Search Tool 대상.
3. tool runner 이미지를 만들어 올리고 `cma-desk-core`에 이미지 URI를 넣어 런타임(V2)을 만듭니다.
4. Skills를 S3에 올리고 에이전트를 만듭니다.
5. 웹 이미지를 만들어 올리고 Kubernetes manifest(네임스페이스, ServiceAccount, Deployment, Service, Ingress)를 적용합니다. Ingress가 내부 ALB를 만듭니다.
6. `cma-desk-edge`(서울): VPC origin, CloudFront 배포. 배포 주소가 정해지면 Cognito callback 주소와 웹 서버 설정에 넣습니다.

- CloudFormation과 `kubectl apply`를 쓰는 방식은 같은 클러스터의 aws-news와 같습니다.
- 배포 전과 후에 Pod가 올라간 노드가 private subnet에 있는지 확인하고 결과를 기록합니다.
- 정리 스크립트는 역순으로 삭제합니다. CMA 에이전트는 삭제가 되지 않으므로 archive합니다. 세션은 삭제합니다. 버킷은 비운 뒤 삭제합니다.
- 실제 AWS 변경은 계획을 한 번에 보여 주고 한 번의 승인을 받은 뒤 진행합니다. 비용 상한은 두지 않습니다(사용자 결정, 2026-12-10).

## 14. 단계

| 단계 | 내용 | 끝났다고 보는 기준 |
| --- | --- | --- |
| 1. 확인 실험 | 먼저 배포에 쓰는 권한을 읽기 전용 호출과 change set 미리 보기로 점검합니다. 이어서 15장의 1번부터 6번과 11번을 가장 작은 구성으로 확인합니다. 만든 자원은 이름을 맞춰 2단계에서 그대로 쓰거나 지웁니다. | 권한 점검 결과와 일곱 항목의 결과 기록 |
| 2. 에이전트 쪽 | 런타임, 게이트웨이 둘, 버킷, 역할, Skills, 에이전트. | 명령줄 스모크: 세 모델 각각 Seoul MCP 도구와 웹 검색을 호출해 답하고, Skill 하나가 `/mnt/outputs`에 파일을 만듭니다. |
| 3. 웹 서버와 화면 | 샘플 모드 화면을 먼저 만들어 모습을 확인받고, 개발 서버에서 실제 CMA에 연결합니다. | 단위 테스트, 브라우저 테스트(가짜 CMA), 실제 세션으로 권한 확인과 중단과 다시 열기 확인 |
| 4. 배포 | EKS, ALB, CloudFront, Cognito. | CloudFront 주소에서 로그인, 대화, SSE, 파일 내려받기 확인. ALB 직접 접근 차단 확인 |
| 5. 마무리 | 문서(README, 아키텍처, 런북, 검증 기록), 화면 캡처, 정리 스크립트 dry run. | 전체 변경 검토 1회와 그 수정 |

검토는 시연 환경 기준으로 단계 끝에 한 번 합니다. 자원을 만들고 지우는 스크립트만 작업 단위로 검토합니다.

## 15. 구현 중 확인할 것

문서로만 확인했거나 확인하지 못한 항목입니다. 1단계에서 먼저 확인합니다.

1. 서울 엔드포인트에서 세 `global.` 프로파일로 세션이 답하는지, 세션별 모델 재정의가 되는지.
2. `AWS_IAM` 게이트웨이의 MCP 서버 대상이 기존 `seoul_opendata_mcp`를 호출하는지, CMA 세션이 그 도구를 쓰는지. 워크숍 게이트웨이는 전용 런타임과 authorizer 없는 구성이어서 같은 조합은 처음입니다.
3. Anthropic TypeScript SDK에서 이 API를 부르는 클라이언트와 설정. AWS 문서는 SDK가 지원한다고만 적습니다. Pod Identity 자격 증명으로 서명되는지도 확인합니다.
4. `event_deltas[]` 프레임의 실제 형태와 누락 빈도, 도구 이벤트의 필드. CloudFront와 ALB를 거친 SSE가 끊기지 않는지.
5. V2 런타임에서 S3 `skills/` mount와 세션별 `outputs/` 쓰기. 첫 메시지에서 컨테이너가 시작하는 데 걸리는 시간.
6. 세션 갱신으로 `tools`의 권한 방식을 바꾸는 요청의 형태. `requires_action`으로 멈춘 상태에서 갱신한 뒤 허용을 보내는 순서가 되는지.
7. 기존 Seoul MCP 런타임의 플랫폼 버전. 인증 방식(authorizer 없음), 프로토콜, 네트워크 방식은 읽었고 플랫폼 버전은 응답에서 확인하지 못했습니다. 같은 날 앞선 `GetAgentRuntime` 호출 한 번은 `AccessDeniedException`이었고 다시 호출했을 때는 성공했습니다. 앞선 거부의 원인은 확인하지 못했으므로 1단계의 권한 점검에 이 호출을 포함합니다.
8. `general` 노드풀의 노드가 private subnet에 있는지, 내부 ALB를 둘 subnet.
9. 유휴 뒤 컨테이너가 교체된 세션에 다시 메시지를 보냈을 때의 동작과 화면 안내.
10. tool runner 번들의 라이선스 파일과 이미지에 추가하는 패키지와 글꼴의 라이선스.
11. 서울의 에이전트가 도쿄 게이트웨이를 `mcp_servers`에 지정하고 `WebSearch`를 호출하는지, 한국어 검색어의 결과 품질, `userLocation` 지정이 되는지.
12. CloudFormation의 게이트웨이 대상 자원이 connector 대상을 지원하는지. 지원하지 않으면 배포 스크립트가 API로 만듭니다.
13. 웹 검색의 월 무료 횟수와 그 뒤의 단가(AgentCore 요금 페이지).

### 15.1 확인 결과 (2026-12-10)

열세 항목을 모두 확인했습니다. 근거 파일은 `docs/verification/`에 있고 `raw/`의 파일 이름은 `phase1.md`의 표에 있습니다.

| 항목 | 결과 | 근거 |
| --- | --- | --- |
| 1. 세 모델과 세션별 모델 지정 | 성공. 세 `global.` 프로파일 모두 답했고 세션마다 모델을 지정했습니다. | `phase1.md` 15-1 |
| 2. Seoul MCP | 성공. `AWS_IAM` 게이트웨이의 대상이 기존 런타임을 호출했고 세션이 도구를 썼습니다. | `phase1.md` 15-2 |
| 3. SDK 클라이언트와 Pod Identity 서명 | 성공. `@anthropic-ai/bedrock-sdk`의 `AnthropicBedrock`을 씁니다. Pod Identity 서명은 배포된 Pod가 만든 세션으로 확인했습니다. | `phase1.md` 15-3, `deploy.md` "사용자 화면에서 한 확인" |
| 4. delta 프레임, CloudFront와 ALB를 거친 SSE | 성공. delta를 이어 붙인 글이 완성된 메시지와 같았습니다. 메시지 없는 스트림이 CloudFront를 거쳐 90초 동안 끊기지 않았습니다. | `phase1.md` 15-4, `deploy.md` "사용자 화면에서 한 확인" |
| 5. Skills mount와 산출물 쓰기, 컨테이너 시작 시간 | 성공. 새 세션의 첫 도구 호출까지 11.0초, 첫 `bash`(pandas, matplotlib) 31.3초, 다음 `bash` 0.7초였습니다. | `phase1.md` 15-5와 "측정값" |
| 6. 세션 갱신과 권한 | 성공. `requires_action`으로 멈춘 상태에서 `tools` 갱신과 허용 전송이 모두 됩니다. 실행 중 갱신은 400입니다. | `phase1.md` 15-6 |
| 7. Seoul MCP 런타임 조회 | 성공. 앞선 `AccessDeniedException`은 런타임 ID가 틀렸을 때의 응답이었습니다. | `preflight.md`, `phase1.md` 15-7 |
| 8. 노드와 subnet | 성공. 설계와 다른 점이 하나 있습니다. 내부 ALB는 노드가 있던 세 영역이 아니라 네 영역의 private subnet에 둡니다. Karpenter가 네 번째 영역에 노드를 만들어 대상 하나가 요청을 받지 못했기 때문입니다. | `preflight.md`, `deploy.md` "찾아서 고친 결함" |
| 9. 유휴 뒤 재개 | 성공. 16분 쉰 세션이 다음 메시지에 답했습니다. 컨테이너는 새것이고 `/mnt/workspace`의 파일은 없어집니다. 화면은 지난 대화를 그대로 보여 줍니다. | `phase1.md` 15-9, `ui.md` |
| 10. 라이선스 | 확인. AWS 번들은 커밋하지 않습니다. 추가한 글꼴은 SIL Open Font License 1.1입니다. | `phase1.md` 15-10 |
| 11. 도쿄 웹 검색 | 성공. 서울 세션이 도쿄 게이트웨이의 `web___WebSearch`를 호출했습니다. `userLocation`은 지정할 수 없습니다. 한국어 검색어의 결과에는 오래된 기사와 일본어 페이지가 섞였습니다. | `phase1.md` 15-11 |
| 12. connector의 CloudFormation 지원 | 성공. 스택으로 만들었습니다. | `infra/web-search.yaml` |
| 13. 웹 검색 요금 | 확인. 매월 처음 5,000건이 무료이고 그 뒤에는 1,000건에 7.00 USD입니다. | `phase1.md` 15-13 |

배포하면서 설계에 없던 것을 세 가지 더했습니다.

- Pod의 종료 전 대기(20초)와 readiness gate입니다. 없을 때는 Pod 두 개를 교체하는 동안 요청 1,313건 중 6건이 실패했고 추가한 뒤에는 1,406건이 모두 성공했습니다(`deploy.md` "Pod 교체와 요청").
- origin 확인 값 교체 절차(`scripts/deploy.sh rotate-origin`)입니다. 교체하는 동안 요청 1,575건이 모두 성공했습니다(`deploy.md` "origin 확인 값 교체").
- 정리 스크립트의 테스트(`scripts/tests/cleanup.test.sh`)입니다. 확인을 할 수 없을 때 삭제를 진행하던 결함을 찾아 고쳤습니다.

12장과 다른 점이 하나 있습니다. origin 확인 헤더 값은 CloudFront와 리스너 규칙 외에 그 규칙을 만드는 Ingress의 annotation에도 있습니다. 네임스페이스 `cma-desk`의 Ingress를 읽을 권한이 있으면 값을 읽습니다.

## 16. 작성자가 정한 것

요청에 없어서 작성자가 정했습니다. 바꾸려면 말씀해 주시면 됩니다.

| 항목 | 정한 내용 | 이유 |
| --- | --- | --- |
| 프로젝트 위치 | `~/my-project/apps/cma` | 오늘 만들어진 빈 디렉터리입니다. |
| 이름 | CMA Desk, 접두사 `cma-desk` | 가칭입니다. |
| EKS 클러스터 | `icn-eks-01` | my-infra의 서울 클러스터이고 aws-news가 같은 경로 구성으로 올라가 있습니다. |
| 접속 주소 | CloudFront 기본 주소 | DNS 작업 없이 바로 동작합니다. `whchoi.net` 이름은 나중에 추가합니다. |
| 로그인 | Cognito 사용자 풀, 웹 서버에서 확인 | ALB 리스너가 HTTP여서 ALB의 Cognito 인증을 쓰지 못합니다. |
| Seoul MCP | 기존 `seoul_opendata_mcp`를 새 게이트웨이의 대상으로 사용 | 키를 다루지 않고 기존 자원을 바꾸지 않습니다. |
| 웹 검색 | 도쿄 게이트웨이의 Web Search Tool connector | 10.2 |
| 화면의 충실도 | 틀은 Claude Code 앱, 대화 영역은 Claude Code 터미널의 표시와 조작 | 1장의 해석 |
| 화면 문구 | Claude Code의 영어 문구가 기본, 한국어 설정 제공 | Claude Code를 써 본 사람에게 같은 문구가 보입니다. |
| 이름과 표지 | 앱의 이름을 쓰고 Anthropic 로고와 `Claude Code` 제품명은 쓰지 않음 | 공식 제품으로 보이지 않게 합니다. |
| 런타임 네트워크 | PUBLIC | AWS 템플릿의 기본값이고 VPC에 변경이 없습니다. |
| 에이전트 수 | 하나, 세션별 재정의 | 5장 |
| 기본 모델과 기본 권한 모드 | Sonnet 5.5, ask permissions | 비용과 속도의 중간, Claude Code의 기본 동작과 같은 방식입니다. |
| Skills 위치와 처음 세 개 | S3 mount, 11장의 세 개 | 이미지를 다시 만들지 않고 추가합니다. |
| 산출물 | 세션별 S3 폴더와 내려받기 | Skill이 만든 파일을 화면에서 받습니다. |
| 기술 구성 | Node.js 24, React 19, esbuild, CloudFormation, Python 스크립트 | bma-openai와 aws-news의 구성입니다. |
| 문서 언어 | 설계와 계획은 한국어, 코드 주석과 커밋 메시지는 영어 | 사용자의 다른 저장소와 같습니다. |
| git | 승인 뒤 `git init`, 원격 없음, 커밋에 AI 표기 없음 | push는 요청이 있을 때만 합니다. |
| PWA의 범위 | 설치, 독립 창, 틀 캐시, 새 버전 안내, 앱이 열려 있는 동안의 알림과 배지 | 요청은 "PWA도 고려, 앱처럼 사용"이었습니다. 서버 푸시와 오프라인 대화 보기는 제외했습니다(2.2). |
| 로그인 유지 시간 | 12시간 (설정 값) | 앱처럼 쓰려면 길수록 편하지만 시연 환경의 계정이므로 하루 단위로 다시 로그인하게 했습니다. |
| 사용량 제한 | 사용자별 하루 세션 수 상한(기본 30개), 모델과 권한 모드 제공 범위 설정 | CMA에 세션 예산 기능이 없습니다. 설계 검토에서 나온 질문을 반영했습니다. |
| 배포 권한이 부족할 때 | 역할을 변경하지 않고 멈춘 뒤 알림 | 개발 서버 역할은 다른 프로젝트도 쓰는 공용 자원입니다. |
| 운영 기간 | 정하지 않음. 정리는 사용자가 정한 때에 실행 | 만든 자원은 사용자의 말 없이 삭제하지 않습니다. |

## 17. 비용 (작성자의 추정)

- 유지 비용: 내부 ALB 한 대와 작은 Pod 두 개입니다. 기존 노드에 들어가지 않으면 Karpenter가 작은 노드를 하나 더합니다. 시간당 0.1 USD 미만으로 추정하고, 배포 뒤에 실제 값을 기록합니다. 게이트웨이 둘은 호출이 없으면 요금이 나오지 않는 것으로 알고 있으며 요금 페이지에서 확인합니다.
- 사용 비용: 모델 token이 대부분입니다. Opus 5.5 세션과 auto mode가 가장 많이 씁니다. AgentCore Runtime은 세션이 실행 중인 시간만큼 나옵니다. 웹 검색은 월 무료 횟수 뒤에 검색마다 나옵니다.
- 구현과 확인에 쓰는 비용에는 상한을 두지 않습니다(사용자 결정, 2026-12-10). 쓴 비용은 단계가 끝날 때 기록해 알립니다.
- 배포 뒤의 사용 비용에는 상한을 강제하는 기능이 없습니다. 사용자별 하루 세션 수 상한이 간접적으로 제한합니다. 계정의 예산 알림이 필요하면 따로 정합니다.

### 17.1 실제 값 (2026-12-10)

유지 비용은 서울 리전의 요금표(AWS Price List API, 2026-12-10 조회)로 계산했습니다.

| 항목 | 단가 | 비고 |
| --- | --- | --- |
| 내부 ALB | 시간당 0.0225 USD와 LCU당 0.008 USD | 요청이 없을 때는 시간 요금이 대부분입니다. |
| Pod 2개가 쓰는 노드 | `c6g.large` on-demand 시간당 0.0770 USD | Pod는 영역 둘에 나뉩니다. 한 Pod는 원래 있던 노드에서, 다른 Pod는 Karpenter가 이 앱 때문에 새로 만든 노드에서 실행 중입니다. 새 노드에는 지금 다른 네임스페이스의 Pod 5개도 있습니다. |
| Secrets Manager 비밀 2개 | 비밀 하나에 월 0.40 USD | 시간당 0.0011 USD입니다. |
| CloudFront, DynamoDB, S3, ECR, Cognito | 사용량 요금 | 고정 요금이 없습니다. ECR의 이미지는 압축된 크기로 0.85 GB쯤입니다(tool runner 이미지 2개, 웹 이미지 1개). |

합하면 시간당 0.02 USD에서 0.10 USD 사이입니다. 새로 만든 노드를 이 앱의 비용으로 모두 계산하면 0.10 USD이고 다른 Pod와 나눠 쓰는 만큼 줄어듭니다. 설계의 추정(시간당 0.1 USD 미만)과 같은 범위입니다.

- 게이트웨이 둘은 호출이 없으면 요금이 나오지 않는다는 추정은 요금 페이지에서 따로 확인하지 못했습니다.
- `icn-eks-01`의 CloudWatch Application Signals 자동 계측이 Pod에 적용되어 그 요금이 더해집니다. 클러스터의 설정이므로 이 앱에서 제외할 수 없습니다.
- 구현과 확인에 쓴 비용은 기록하지 못했습니다. 2026-12-10 현재 Cost Explorer에 당일 자료가 없고 계정에서 다른 프로젝트도 Bedrock을 쓰므로 서비스별 합계로는 이 앱의 몫을 나눌 수 없습니다. 스택에는 `Project=cma-desk` 태그가 있습니다. 이 태그를 비용 할당 태그로 활성화하면 그 뒤의 비용은 태그로 볼 수 있습니다.

## 18. 사용자가 정할 것

설계 검토(다른 에이전트가 구현자 입장에서 문서를 읽음)에서 나온 질문 중 작성자가 정할 수 없는 두 가지입니다. 답이 없으면 적어 둔 기본값으로 진행합니다.

1. Seoul MCP 연결이 기존 런타임으로 되지 않을 때의 방법(10.1). 기본값은 그때 멈추고 다시 묻는 것입니다. 미리 정하면 1단계가 멈추지 않습니다. 작성자의 권고는 전용 런타임이고, 이 경우 기존 런타임의 환경 변수를 출력 없이 복사하는 것을 승인받아야 합니다.
2. 로그인하는 사람과 수, 운영 기간(12장). 기본값은 작성자와 소수의 시연용 계정이고, 기간은 정하지 않습니다.
