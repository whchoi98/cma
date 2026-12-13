<!-- Prune test: keep a line only if removing it would cause Claude to make a mistake. Leave out what Claude can read from the code or config. -->

# CMA Desk

## Overview

Claude Managed Agents for Amazon Bedrock(CMA) 에이전트를 Seoul MCP, AgentCore Web Search, Skills와 연결하고 Claude Code 터미널처럼 보이는 웹 화면으로 제공하는 데모 앱이다. 구성은 `docs/architecture.md`, 운영 절차는 `docs/runbook.md`, 배포하며 확인한 기록은 `docs/verification/`, 설계는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`, 구현 계획은 `docs/superpowers/plans/2026-12-10-cma-desk.md`에 있다.

## Tech Stack

- 웹 서버: 프레임워크 없이 `node:http`로 만든 Node.js 서버(`web/*.js`). 테스트는 `node --test`.
- 화면: React를 esbuild로 묶는다(`web/build-ui.mjs`, 결과는 `web/dist/`). TypeScript와 CSS 프레임워크는 쓰지 않는다.
- 인프라: CloudFormation 템플릿 세 개(`infra/*.yaml`)와 Kubernetes 매니페스트 하나(`infra/k8s/web.yaml`). 배포는 bash와 AWS CLI로 한다(`scripts/deploy.sh`). CDK와 Terraform은 쓰지 않는다.
- tool runner: AWS 번들 이미지 위에 Python 3, pandas, matplotlib을 더한다(`runner/Dockerfile`). Skill의 스크립트는 이 이미지에서 실행되므로 그 안에 없는 도구(`git`, `node`, `pip`)를 쓰지 않는다.

## Project Structure

```text
agent/     CMA 에이전트 정의와 시스템 prompt, 정의를 CMA에 반영하는 스크립트
infra/     CloudFormation 템플릿(core, edge, web-search)과 k8s 매니페스트
runner/    tool runner 이미지. AWS 번들은 runner/.bundle/에 내려받고 커밋하지 않는다
skills/    S3의 skills/로 올라가는 Skill 폴더(tests/만 제외). 여기에 둔 파일은 에이전트 세션에 마운트된다
web/       웹 서버(*.js), 화면(ui/), 앱 테스트(tests/)
scripts/   배포, 확인, 정리, 사용자 생성 스크립트와 그 테스트(scripts/tests/)
tests/     Claude Code 하네스 테스트(hook, 구조). 앱 테스트는 web/tests와 scripts/tests에 있다
docs/      구성, 운영 절차, 확인 기록, 구현 참조(reference/), ADR(decisions/), runbook(runbooks/)
```

## Conventions

- 리전: 웹 검색 게이트웨이만 `ap-northeast-1`, 나머지는 모두 `ap-northeast-2`.
- 이름: 자원 접두사 `cma-desk`, 런타임 `cma_desk_runner`, 네임스페이스 `cma-desk`, 에이전트 `cma-desk`, 클러스터 `icn-eks-01`.
- 모델 ID: `global.anthropic.claude-opus-5-5`, `global.anthropic.claude-sonnet-5-5`(기본), `global.anthropic.claude-haiku-5-5`. 다른 형태의 모델 이름은 쓰지 않는다.
- CMA 호출 헤더는 SDK(`@anthropic-ai/bedrock-sdk`)가 직접 추가한다(`anthropic-beta: managed-agents-2026-04-01`, `anthropic-version: 2026-10-21`). 코드에서 덮어쓰지 않는다. 생성과 이벤트 전송 요청은 재시도 0회(`{ maxRetries: 0 }`)로 보낸다.
- Node.js 24 이상, ESM. 의존성은 정확한 버전으로 고정하고(`npm install --save-exact`) `package-lock.json`을 커밋한다.
- 커밋: 원격 `origin`은 GitHub의 공개 저장소 `whchoi98/cma`다. push는 사용자가 말할 때만 한다. 메시지는 영어, AI 표기와 `Co-Authored-By` 없음. 코드 주석은 영어, 문서는 한국어.
- 릴리스: 버전은 `web/package.json`, `CHANGELOG.md`의 절 제목, 태그 `v<버전>` 세 곳에 같은 값으로 쓴다. 태그와 GitHub Release는 사용자가 말할 때만 만든다. 절차는 `docs/runbook.md`의 "릴리스"에 있다.
- 문서 언어의 예외: `CHANGELOG.md`, `docs/reference/`, `docs/decisions/`, `docs/runbooks/`는 영어와 한국어를 한 파일에 함께 쓴다(영어가 먼저). `/project-init:sync-docs`와 `check-bilingual.py`가 이 형식을 점검한다.
- 환경 식별자(계정 ID, ARN, CloudFront 주소, 보안 그룹과 subnet과 VPC ID, 런타임과 에이전트와 세션 ID, memory store와 memory의 ID, Cognito 풀 ID와 도메인)는 커밋하지 않는다. 실제 값은 `infra/env.local.sh`(gitignore)에만 둔다. 커밋 전에 `scripts/check-identifiers.sh`가 통과해야 한다.
- 비밀 값(로그인 암호, Seoul API 키, origin 확인 헤더 값, 쿠키 서명 키)은 저장소, 스택 출력, 로그, 터미널 출력에 남기지 않는다. `GetAgentRuntime` 결과의 환경 변수 필드는 조회하지 않는다.
- AWS 번들(tool runner 바이너리, Dockerfile, 템플릿)은 커밋하지 않는다(`runner/.bundle/`). AWS Intellectual Property License로 제공되고 CMA 사용 목적으로만 쓸 수 있다.
- 공유 자원은 추가만 한다. `seoul_opendata_mcp`, `seoul-workshop-gateway`, `icn-eks-01`의 공용 구성과 다른 네임스페이스, 개발 서버 역할은 변경하지 않는다. 만든 자원은 사용자의 말 없이 삭제하지 않는다.
- Pod는 private subnet에만 배치한다. 외부 접속 경로는 CloudFront, VPC origin, 내부 ALB, Pod 순서다. 배포 전과 후에 확인해 기록한다.
- 화면: 앱 이름은 CMA Desk이고 Anthropic 로고와 `Claude Code` 제품명은 표지로 쓰지 않는다. 옆면 강조 막대, 한쪽만 굵은 테두리 카드, 알약형 배지를 쓰지 않는다. 페이지는 화면 폭 전체를 쓴다.
- 웹 검색 결과를 쓴 답에는 출처 링크가 있어야 한다.
- service worker는 앱의 틀만 캐시한다. `/api/*`, `/auth/*`, SSE는 가로채지 않고 대화 내용은 Cache Storage에 저장하지 않는다. `sw.js`와 manifest는 `Cache-Control: no-cache`로 응답한다.
- 정적 파일(틀, manifest, service worker, 아이콘)은 로그인 없이 응답하고 `/api/*`만 로그인을 요구한다.

## Key Commands

```bash
bash scripts/setup.sh                        # 저장소를 새로 받았을 때 한 번: npm ci, .env, core.hooksPath=.githooks
scripts/check-identifiers.sh --all           # 추적 중인 모든 파일의 식별자 점검
bash scripts/tests/check-identifiers.test.sh # 점검 스크립트의 테스트
bash scripts/tests/deploy.test.sh            # 배포 스크립트(web, rotate-origin)의 테스트. 가짜 CLI로 실행한다
bash scripts/tests/cleanup.test.sh           # 정리 스크립트의 테스트. 가짜 CLI로 실행한다
bash scripts/tests/create-user.test.sh       # 사용자 생성 스크립트의 테스트. 가짜 CLI와 script(1)의 가상 터미널로 실행한다
npm --prefix web test                        # 웹 서버와 화면 로직의 테스트(cd web && npm test와 같다)
cd web && CMA_UI_PLAYWRIGHT=<playwright-core 폴더> npm run test:browser  # 브라우저 테스트
bash skills/tests/test_scripts.sh            # Skill 스크립트의 테스트
bash tests/run-all.sh                        # Claude Code 하네스 테스트(hook, 비밀 값 패턴, 구조)
scripts/deploy.sh status                     # 스택 셋의 상태
scripts/deploy.sh <단계> --dry-run           # 변경 세트만 보고 지운다
scripts/verify-web.sh && scripts/verify-edge.sh   # 배포된 경로의 읽기 전용 확인
scripts/cleanup.sh all                       # 지울 대상만 출력한다. --yes는 사용자의 말이 있을 때만 쓴다
```

Verify a change: `npm --prefix web test`
변경을 끝냈다고 알리기 전에 실행한다. 2초쯤 걸린다. `scripts/`를 고쳤으면 그 스크립트의 테스트(`scripts/tests/`)를, `skills/`를 고쳤으면 `bash skills/tests/test_scripts.sh`를, `.claude/`나 `tests/`를 고쳤으면 `bash tests/run-all.sh`를 대신 실행한다. 문법 확인만 했거나 명령이 시작하지 못했으면 확인한 것이 아니다. 여기서 실행할 수 없으면 어떤 확인을 건너뛰었고 왜인지 말한다.

## 배포할 때

- `scripts/deploy.sh web`은 `web/`의 변경을 커밋한 뒤에 실행한다. 이미지 태그가 `web/`을 마지막으로 바꾼 커밋의 해시다.
- 웹 서버는 로컬에서 `cd web && npm run build && DATA_MODE=sample AUTH_MODE=dev HOST=127.0.0.1 node index.js`로 실행하면 AWS와 로그인 없이 샘플 이벤트로 동작한다. 화면 작업과 브라우저 테스트는 이 모드를 쓴다. `AUTH_MODE=dev`는 `HOST=127.0.0.1`일 때만 허용된다.
- `icn-eks-01`의 Karpenter는 Pod를 언제든 교체한다. Pod의 종료 전 대기(preStop)와 readiness gate를 빼지 않는다.
- origin 확인 값은 `scripts/deploy.sh rotate-origin`으로만 교체한다. 비밀 값을 직접 바꾸면 CloudFront와 ALB의 값이 달라져 모든 요청이 403이 된다.

---

## Auto-Sync Rules

Claude가 작업하면서 적용하는 규칙이다. 자동으로 실행되는 것은 없다. 문서는 그 문서가 설명하는 코드와 같은 커밋에서 고친다.

- 구성 요소나 요청 흐름이 바뀌면 `docs/architecture.md`를 고친다. README의 구성도(`docs/images/architecture/`)가 달라졌으면 `bash docs/images/architecture/build.sh`로 다시 만든다.
- 되돌리기 어려운 선택이거나 나중에 읽는 사람이 이유를 물을 선택이면 ADR을 추가한다(`/add-adr`).
- 모듈 `CLAUDE.md`는 코드에 드러나지 않는 규칙이 있는 모듈에만 추가한다(`/add-module`). `skills/` 아래에는 두지 않는다. 그 폴더는 `tests/`를 뺀 전부가 S3에 올라가 에이전트 세션에 마운트된다.
- 압박을 받으며 반복할 절차(배포, 되돌리기, 값 교체)는 runbook으로 쓴다(`/add-runbook`). 지금 절차는 `docs/runbook.md`에 있고 `/deploy`는 `docs/runbooks/deploy-production.md`를 따른다.
- 이 파일이 설명하는 명령, 규칙, 구조가 바뀌면 이 파일을 고친다.

### ADR Numbering

`docs/decisions/ADR-*.md`에서 가장 큰 번호를 찾아 1을 더한다.
형식: `ADR-NNN-concise-title.md`

## Implementation References
<!-- AUTO-MANAGED:references -->
Layer-by-layer implementation guides in `docs/reference/`. See [INDEX](docs/reference/INDEX.md).
- [Infrastructure](docs/reference/infrastructure.md)
- [API](docs/reference/api.md)
- [IaC](docs/reference/iac.md)
- [Frontend](docs/reference/frontend.md)
- [UI](docs/reference/ui.md)
- [Security](docs/reference/security.md)
- [Agent · LLM](docs/reference/agent-llm.md)
<!-- /AUTO-MANAGED -->
