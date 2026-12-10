# CMA Desk

Claude Managed Agents for Amazon Bedrock(CMA) 에이전트를 Seoul MCP, AgentCore Web Search, Skills와 연결하고 Claude Code 터미널처럼 보이는 웹 화면으로 제공하는 데모 앱이다. 설계는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`, 구현 계획은 `docs/superpowers/plans/2026-12-10-cma-desk.md`에 있다.

## 지켜야 할 것

- 리전: 웹 검색 게이트웨이만 `ap-northeast-1`, 나머지는 모두 `ap-northeast-2`.
- 이름: 자원 접두사 `cma-desk`, 런타임 `cma_desk_runner`, 네임스페이스 `cma-desk`, 에이전트 `cma-desk`, 클러스터 `icn-eks-01`.
- 모델 ID: `global.anthropic.claude-opus-5-5`, `global.anthropic.claude-sonnet-5-5`(기본), `global.anthropic.claude-haiku-5-5`. 다른 형태의 모델 이름은 쓰지 않는다.
- CMA 호출 헤더는 SDK(`@anthropic-ai/bedrock-sdk`)가 직접 추가한다(`anthropic-beta: managed-agents-2026-04-01`, `anthropic-version: 2026-10-21`). 코드에서 덮어쓰지 않는다. 생성과 이벤트 전송 요청은 재시도 0회(`{ maxRetries: 0 }`)로 보낸다.
- Node.js 24 이상, ESM. 의존성은 정확한 버전으로 고정하고(`npm install --save-exact`) `package-lock.json`을 커밋한다.
- 커밋: 로컬 커밋만 한다. 원격과 push는 없다. 메시지는 영어, AI 표기와 `Co-Authored-By` 없음. 코드 주석은 영어, 문서는 한국어.
- 환경 식별자(계정 ID, ARN, CloudFront 주소, 보안 그룹과 subnet과 VPC ID, 런타임과 에이전트와 세션 ID, Cognito 풀 ID와 도메인)는 커밋하지 않는다. 실제 값은 `infra/env.local.sh`(gitignore)에만 둔다. 커밋 전에 `scripts/check-identifiers.sh`가 통과해야 한다.
- 비밀 값(로그인 암호, Seoul API 키, origin 확인 헤더 값, 쿠키 서명 키)은 저장소, 스택 출력, 로그, 터미널 출력에 남기지 않는다. `GetAgentRuntime` 결과의 환경 변수 필드는 조회하지 않는다.
- AWS 번들(tool runner 바이너리, Dockerfile, 템플릿)은 커밋하지 않는다(`runner/.bundle/`). AWS Intellectual Property License로 제공되고 CMA 사용 목적으로만 쓸 수 있다.
- 공유 자원은 추가만 한다. `seoul_opendata_mcp`, `seoul-workshop-gateway`, `icn-eks-01`의 공용 구성과 다른 네임스페이스, 개발 서버 역할은 변경하지 않는다. 만든 자원은 사용자의 말 없이 삭제하지 않는다.
- Pod는 private subnet에만 배치한다. 외부 접속 경로는 CloudFront, VPC origin, 내부 ALB, Pod 순서다. 배포 전과 후에 확인해 기록한다.
- 화면: 앱 이름은 CMA Desk이고 Anthropic 로고와 `Claude Code` 제품명은 표지로 쓰지 않는다. 옆면 강조 막대, 한쪽만 굵은 테두리 카드, 알약형 배지를 쓰지 않는다. 페이지는 화면 폭 전체를 쓴다.
- 웹 검색 결과를 쓴 답에는 출처 링크가 있어야 한다.
- service worker는 앱의 틀만 캐시한다. `/api/*`, `/auth/*`, SSE는 가로채지 않고 대화 내용은 Cache Storage에 저장하지 않는다. `sw.js`와 manifest는 `Cache-Control: no-cache`로 응답한다.
- 정적 파일(틀, manifest, service worker, 아이콘)은 로그인 없이 응답하고 `/api/*`만 로그인을 요구한다.

## 자주 쓰는 명령

```bash
git config core.hooksPath .githooks          # 저장소를 새로 받았을 때 한 번
scripts/check-identifiers.sh --all           # 추적 중인 모든 파일의 식별자 점검
bash scripts/tests/check-identifiers.test.sh # 점검 스크립트의 테스트
```
