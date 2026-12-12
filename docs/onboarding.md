# Developer Onboarding

CMA Desk 저장소에서 처음 작업하는 사람이 읽는 문서다. 로컬에서는 AWS 계정과 로그인 없이 샘플 모드로 서버와 화면을 실행한다. 배포하고 운영하는 절차는 `docs/runbook.md`에 있다.

## Quick Start

### 1. Prerequisites

- [ ] git
- [ ] Node.js 24 이상(`web/package.json`의 `engines`)
- [ ] 저장소 접근: 공개 저장소이므로 clone에는 권한이 필요 없다. push는 소유자가 말할 때만 한다
- [ ] 환경 변수: 로컬 샘플 모드는 `.env.example`의 값 그대로 실행된다. `scripts/setup.sh`가 이 파일을 `.env`로 복사한다
- [ ] 배포할 때만 필요한 것: AWS CLI 2, `kubectl`, Docker(buildx), `jq`, `envsubst`와 배포 자격 증명. 목록은 `docs/runbook.md`의 "준비물"에 있다
- [ ] 브라우저 테스트와 화면 캡처에만 필요한 것: `playwright` 또는 `playwright-core` 패키지가 설치된 폴더

### 2. Setup

저장소를 받은 뒤 최상위 폴더에서 한 번 실행한다.

```bash
bash scripts/setup.sh
```

이 스크립트는 네 가지를 한다.

1. git과 Node.js 24 이상이 있는지 확인한다.
2. `web/`에서 `npm ci`를 실행해 `web/package-lock.json`에 고정된 버전을 설치한다.
3. `.env`가 없으면 `.env.example`을 `.env`로 복사한다.
4. `git config core.hooksPath .githooks`를 설정한다. 그 뒤로 커밋할 때 `.githooks/pre-commit`(환경 식별자 점검)과 `.githooks/commit-msg`(`Co-Authored-By` 줄 제거)가 실행된다.

서버는 화면을 빌드한 뒤에 시작한다.

```bash
cd web && npm run build && node --env-file=../.env index.js
```

브라우저에서 `http://127.0.0.1:8080`을 연다. `.env`의 값(`DATA_MODE=sample`, `AUTH_MODE=dev`, `HOST=127.0.0.1`)에서는 로그인과 AWS 호출 없이 `web/sample-events.json`의 이벤트로 동작한다.

`.env` 없이 실행하려면 변수를 명령에 직접 준다.

```bash
cd web && npm run build && DATA_MODE=sample AUTH_MODE=dev HOST=127.0.0.1 node index.js
```

화면(`web/ui/`)을 고친 뒤에는 `npm run build`를 다시 실행한다. 서버는 빌드 결과인 `web/dist/`의 파일을 제공한다. 서버 파일(`web/*.js`)을 고친 뒤에는 서버를 다시 시작한다.

### 3. Verify

```bash
npm --prefix web test                  # 웹 서버와 화면 로직의 테스트
bash tests/run-all.sh                  # Claude Code 하네스 테스트(hook, 구조)
scripts/check-identifiers.sh --all     # 추적 중인 모든 파일의 환경 식별자 점검
curl -s http://127.0.0.1:8080/healthz  # 서버를 실행한 상태에서 ok가 나오면 정상
```

고친 곳에 따라 아래 테스트를 더 실행한다.

| 고친 곳 | 명령 | 필요한 것 |
| --- | --- | --- |
| `scripts/` | `bash scripts/tests/check-identifiers.test.sh`, `bash scripts/tests/deploy.test.sh`, `bash scripts/tests/cleanup.test.sh`, `bash scripts/tests/create-user.test.sh` 중 고친 스크립트의 테스트 | 없음. 가짜 CLI로 실행한다 |
| `skills/` | `bash skills/tests/test_scripts.sh` | Docker와 로컬의 `cma-desk-runner` 이미지(`runner/build.sh`로 만든다) |
| `web/ui/` | `cd web && CMA_UI_PLAYWRIGHT=<패키지 폴더> npm run test:browser` | `playwright` 또는 `playwright-core` 패키지 |
| `.claude/`, `tests/` | `bash tests/run-all.sh` | 없음 |

Claude Code에서는 `/test-all`이 이 테스트들을 실행한다.

## Project Overview

CMA Desk는 Claude Managed Agents for Amazon Bedrock(CMA) 에이전트를 Seoul MCP, AgentCore Web Search, Skills와 연결하고 터미널 모양의 웹 화면으로 제공하는 데모 앱이다. 브라우저의 요청은 CloudFront, 내부 ALB, `icn-eks-01`의 Pod 순서로 전달되고 웹 서버가 CMA API를 호출한다.

| 폴더 | 내용 |
| --- | --- |
| `agent/` | CMA 에이전트 정의와 시스템 prompt, 정의를 CMA에 반영하는 스크립트 |
| `infra/` | CloudFormation 템플릿 셋과 Kubernetes 매니페스트 |
| `runner/` | tool runner 이미지 |
| `skills/` | S3의 `skills/`로 올라가 에이전트 세션에 마운트되는 Skill 폴더 |
| `web/` | 웹 서버(`web/*.js`), 화면(`web/ui/`), 앱 테스트(`web/tests/`) |
| `scripts/` | 배포, 확인, 정리, 사용자 생성 스크립트와 그 테스트 |
| `tests/` | Claude Code 하네스 테스트 |
| `docs/` | 구성, 운영 절차, 확인 기록, 구현 참조, ADR, runbook |

- `CLAUDE.md`에서 프로젝트의 배경과 규칙을 읽는다
- `docs/architecture.md`에서 시스템 구성과 요청 흐름을 읽는다
- `docs/decisions/`에서 아키텍처 결정 기록(ADR)을 본다. 첫 기록은 `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`이고 새 기록은 양식(`docs/decisions/.template.md`)으로 쓴다. 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있다
- 계층별 구현 참조는 `docs/reference/INDEX.md`에서 시작한다

## Development Workflow

- 커밋 메시지는 영어로 쓴다. `git log`의 메시지처럼 동사로 시작하는 한 줄이다(예: `Add cleanup script`). AI 표기와 `Co-Authored-By` 줄은 쓰지 않는다. `.githooks/commit-msg`가 그 줄을 제거한다.
- 커밋할 때마다 `.githooks/pre-commit`이 `scripts/check-identifiers.sh --staged`를 실행한다. 계정 ID, ARN, CloudFront 주소 같은 환경 식별자가 있으면 커밋을 거절한다. 실제 값은 gitignore된 `infra/env.local.sh`에만 둔다.
- 원격 `origin`은 공개 저장소다. push는 소유자가 말할 때만 한다.
- 코드 주석은 영어, 문서는 한국어로 쓴다. `CHANGELOG.md`, `docs/reference/`, `docs/decisions/`, `docs/runbooks/`는 영어와 한국어를 한 파일에 함께 쓴다.
- 의존성은 정확한 버전으로 고정한다(`npm install --save-exact`). `web/package-lock.json`을 함께 커밋한다.
- 문서는 그 문서가 설명하는 코드와 같은 커밋에서 고친다. 구성이나 요청 흐름이 바뀌면 `docs/architecture.md`를, API가 바뀌면 `docs/api-reference.md`를 고친다.
- 변경을 끝냈다고 알리기 전에 `npm --prefix web test`를 실행한다. `scripts/`나 `skills/`를 고쳤으면 위 표의 테스트를 실행한다.
- 배포는 소유자가 시작한다. `scripts/deploy.sh web`은 `web/`의 변경을 커밋한 뒤에 실행한다. 이미지 태그가 `web/`을 마지막으로 바꾼 커밋의 해시이기 때문이다. 절차는 `docs/runbooks/deploy-production.md`와 `docs/runbook.md`에 있다.
- Claude Code의 프로젝트 명령은 `/test-all`(테스트 실행), `/review`(변경 검토), `/deploy`(배포 runbook을 따르는 배포)다.

## Key Concepts

- **CMA 에이전트와 세션**: 에이전트 `cma-desk` 하나가 모든 대화에 답한다. 대화 하나가 CMA 세션 하나이고 세션마다 모델과 도구 권한을 정한다. 정의는 `agent/definition.mjs`에 있다.
- **이벤트**: 대화는 CMA 이벤트의 목록이다. 서버는 이벤트를 SSE로 전달하고 화면은 `web/ui/state.js`의 `reduce`로 이벤트에서 화면 상태를 만든다. CMA는 지난 이벤트를 다시 보내지 않으므로 화면은 스트림을 먼저 열고 `ready`를 받은 뒤 이벤트 목록을 읽는다.
- **소유자 확인**: CMA에는 사용자별 격리가 없다. 서버가 DynamoDB에 세션의 소유자를 기록하고 `/api/sessions/:id` 경로마다 먼저 확인한다(`web/sessions.js`의 `owned`).
- **권한 모드**: ask permissions, auto mode, bypass permissions 세 가지다. 모드는 도구마다의 정책으로 바뀌어 세션에 적용된다(`web/modes.js`의 `toolsForMode`).
- **tool runner**: `bash`, `read`, `write` 같은 내장 도구를 실행하는 컨테이너다. AgentCore Runtime `cma_desk_runner`에서 세션마다 하나씩 실행된다. Skill의 스크립트도 이 이미지에서 실행되므로 이미지에 없는 도구(`git`, `node`, `pip`)를 쓰지 않는다.
- **MCP 게이트웨이**: Seoul 데이터 도구(`seoul___<도구>`)는 서울의 게이트웨이, 웹 검색(`web___WebSearch`)은 도쿄의 게이트웨이를 거친다. 웹 검색 connector가 서울에서 제공되지 않기 때문이다.
- **Skill**: `skills/<이름>/SKILL.md`와 같은 폴더의 스크립트다. S3에 올라가 세션의 `/mnt/skills`에 읽기 전용으로 마운트된다. 결과 파일은 `/mnt/outputs`에 저장해야 화면의 Files 영역에 보인다.
- **샘플 모드**: `DATA_MODE=sample`이면 `web/sample.js`가 CMA를 대신해 `web/sample-events.json`을 재생한다. 화면 작업과 브라우저 테스트는 이 모드를 쓴다.
- **환경 식별자와 비밀 값**: 저장소가 공개되어 있다. 식별자는 `infra/env.local.sh`에만 두고 비밀 값은 Secrets Manager가 만든다. 둘 다 저장소, 로그, 터미널 출력에 남기지 않는다.

## Troubleshooting

| 증상 | 원인 | 조치 |
| --- | --- | --- |
| 서버가 `AUTH_MODE=dev is allowed only with HOST=127.0.0.1`로 끝난다 | 개발 모드는 로컬 주소에서만 허용된다 | `HOST=127.0.0.1`을 설정한다 |
| 서버가 설정 오류 여러 줄을 내고 끝난다 | `web/config.js`가 환경 변수의 문제를 한 번에 모두 알린다. live 모드와 Cognito 모드는 변수가 더 필요하다 | 로컬에서는 `.env.example`의 값(`DATA_MODE=sample`, `AUTH_MODE=dev`)을 쓴다 |
| 브라우저에 `not found`만 보인다 | `web/dist/`가 없다. 서버는 빌드 결과만 제공한다 | `cd web && npm run build` |
| 화면을 고쳤는데 그대로다 | 빌드를 다시 하지 않았다 | `cd web && npm run build` 뒤에 새로 고친다 |
| 브라우저 테스트가 모두 건너뛴 것으로 나온다 | `CMA_UI_PLAYWRIGHT`가 없다 | Playwright 패키지의 폴더를 이 변수로 준다 |
| `bash skills/tests/test_scripts.sh`가 `no cma-desk-runner image found`로 끝난다 | 로컬에 tool runner 이미지가 없다 | `runner/build.sh`로 이미지를 만든다 |
| 커밋이 `file:line: pattern-name` 줄을 내고 거절된다 | staged 파일에 환경 식별자가 있다 | 그 값을 지우거나 자리 표시자로 바꾼다. 실제 값은 `infra/env.local.sh`에만 둔다 |
| 커밋할 때 hook이 실행되지 않는다 | `core.hooksPath`가 설정되지 않았다 | `bash scripts/setup.sh`를 다시 실행한다 |
| `scripts/deploy.sh web`이 거절한다 | `web/`에 커밋하지 않은 변경이 있다 | 변경을 커밋한 뒤 다시 실행한다 |

배포된 환경의 문제는 `docs/runbook.md`의 "문제 해결"에 있다.

## Resources

- `CLAUDE.md`: 프로젝트의 규칙과 명령
- `docs/architecture.md`: 구성, 요청 흐름, 역할과 권한
- `docs/runbook.md`: 배포, 사용자 추가, Skill 추가, 값 교체, 문제 해결, 정리
- `docs/runbooks/deploy-production.md`: `/deploy`가 따르는 배포 runbook
- `docs/api-reference.md`: 웹 서버의 경로와 요청, 응답
- `docs/reference/INDEX.md`: 계층별 구현 참조(인프라, API, IaC, 프론트엔드, UI, 보안, Agent · LLM)
- `docs/verification/`: 배포하면서 확인한 기록
- `docs/superpowers/specs/2026-12-10-cma-desk-design.md`: 설계와 선택의 이유
- `docs/superpowers/plans/2026-12-10-cma-desk.md`: 구현 계획
- `docs/screens/`: 샘플 모드 화면의 캡처
