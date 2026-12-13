# CMA Desk

버전 1.0.0 (2026-12-13). 변경 내역은 [CHANGELOG.md](CHANGELOG.md)에, 릴리스는 [GitHub Releases](https://github.com/whchoi98/cma/releases)에 있습니다.

## 개요

Claude Managed Agents for Amazon Bedrock(preview)으로 만든 에이전트를 브라우저에서 터미널처럼 쓰는 데모 앱입니다. 슬래시 명령, 권한 확인, 권한 모드 전환, 도구 호출 표시가 터미널의 코딩 에이전트와 같은 방식으로 동작합니다. PWA로 설치하면 앱처럼 씁니다.

에이전트는 세 가지를 씁니다. 서울 공공데이터 MCP 서버(인구, 혼잡도, 문화 행사 같은 서울시 데이터), Amazon Bedrock AgentCore Web Search(출처 링크가 붙는 웹 검색), Skills(차트, 브리핑, 보고서를 만드는 절차와 스크립트)입니다. 모델은 Opus 5.5, Sonnet 5.5, Haiku 5.5 가운데 화면에서 고릅니다.

접속 경로는 CloudFront, VPC origin, private subnet의 내부 ALB, EKS Pod 순서입니다. 에이전트의 도구는 서울 리전의 AgentCore Runtime(V2)에서 실행됩니다. 웹 검색 게이트웨이만 도쿄 리전에 있습니다.

![CMA Desk 화면: 대화와 도구 호출, 오른쪽에 파일과 Skills](docs/screens/desk-1280-dark-panel.png)

| 권한 확인 | 좁은 화면 |
| --- | --- |
| ![권한 확인 상자](docs/screens/desk-1280-light-dialog.png) | ![좁은 화면의 대화](docs/screens/desk-390-dark.png) |

## 주요 기능

- **터미널 모양의 대화 화면**: 슬래시 명령, 도구 호출 표시, 세션 목록을 브라우저에서 씁니다.
- **권한 확인과 권한 모드**: ask permissions, auto mode, plan mode, bypass permissions 가운데 고르고, 확인이 필요한 도구 호출은 실행 전에 묻습니다. 파일 변경은 diff로 보여 줍니다.
- **할 일 목록, 질문, 계획**: 에이전트가 할 일 목록을 갱신하고, 선택형 질문을 하고, 계획 모드에서는 계획을 먼저 승인받습니다.
- **입력 방식**: `!`로 셸 명령을 바로 실행하고 `@`로 세션의 파일을 가리키며 이미지와 파일을 첨부합니다.
- **도구 세 가지**: 서울 공공데이터 MCP, 출처 링크가 붙는 웹 검색, Skills를 한 에이전트가 씁니다.
- **웹 검색 결과의 판단**: 에이전트가 검색 결과마다 질문과의 관련, 게시일, 페이지를 쓴 곳, 다른 결과와의 일치를 보고 답합니다. 한국 주제는 한국 사이트에서 먼저 찾고, 부족하면 다시 검색하며, 답의 끝에 출처 목록을 둡니다.
- **세션 사이의 기억**: 한 세션에서 기억해 달라고 한 내용을 다음 세션이 읽습니다. 사용자마다 CMA memory store 하나를 쓰고 저장된 내용은 `/memory`에서 보고 고치고 지웁니다.
- **파일과 산출물**: 에이전트가 만든 차트와 보고서를 화면의 Files 영역에서 엽니다.
- **답 복사**: 답 아래의 복사(Copy) 버튼이 그 답의 Markdown을 클립보드에 복사합니다.
- **사용자별 세션**: Cognito 로그인 뒤 자기 세션만 보입니다. 가입은 꺼져 있고 사용자는 스크립트로 만듭니다.
- **PWA**: 설치하면 앱처럼 쓰고 대화 내용은 기기에 캐시하지 않습니다.

## 아키텍처

메시지 한 번은 브라우저에서 CloudFront, 내부 ALB, 웹 서버 Pod, CMA API를 거쳐 모델과 도구로 전달됩니다. 번호는 그 순서이고 값은 2026-12-13의 템플릿과 매니페스트 기준입니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture/build/01-detail-architecture_16x9_dark.png">
  <img src="docs/images/architecture/build/01-detail-architecture_16x9_light.png" alt="CMA Desk의 상세 아키텍처: 브라우저, CloudFront, VPC origin, 프라이빗 서브넷의 내부 ALB와 웹 서버 Pod, CMA API와 사용자별 memory store, 모델 추론, AgentCore Runtime의 tool runner와 S3, 서울의 AgentCore Gateway와 Seoul MCP 런타임, 도쿄의 AgentCore Gateway와 Web Search Tool">
</picture>

구성 요소, 요청 흐름, 역할과 권한은 [docs/architecture.md](docs/architecture.md)에 있습니다. 그림은 `bash docs/images/architecture/build.sh`로 다시 만듭니다.

## 사전 요구 사항

- 로컬 실행과 테스트: git, Node.js 24 이상
- 배포: AWS CLI 2, `kubectl`, Docker(buildx), `jq`, `envsubst`, 그리고 EKS 클러스터와 두 리전(`ap-northeast-2`, `ap-northeast-1`)의 스택을 바꿀 권한

## 설치 방법

```bash
# 저장소를 받습니다
git clone https://github.com/whchoi98/cma.git
cd cma

# 의존성 설치, .env 생성, git hook 경로 설정을 한 번에 합니다
bash scripts/setup.sh
```

## 사용법

```bash
# AWS와 로그인 없이 샘플 이벤트로 실행합니다
cd web && npm run build && node --env-file=../.env index.js
# 브라우저에서 http://127.0.0.1:8080 을 엽니다
```

AWS에 배포하는 순서와 확인 방법은 [docs/runbook.md](docs/runbook.md)와 [docs/runbooks/deploy-production.md](docs/runbooks/deploy-production.md)에 있습니다. 배포는 `scripts/deploy.sh <단계>`로 하고 `--dry-run`으로 변경 세트를 먼저 봅니다.

## 환경 설정

웹 서버가 읽는 변수는 [.env.example](.env.example)에 모두 있습니다. 로컬 실행에 쓰는 값은 네 개입니다.

| 변수 | 설명 | 기본값 |
| --- | --- | --- |
| `HOST` | 서버가 받는 주소. `AUTH_MODE=dev`는 `127.0.0.1`에서만 허용됩니다 | `127.0.0.1` |
| `PORT` | 서버 포트 | `8080` |
| `DATA_MODE` | `sample`은 기록된 이벤트를 쓰고 `live`는 CMA, DynamoDB, S3를 호출합니다 | `sample` |
| `AUTH_MODE` | `dev`는 로그인 없는 로컬 사용자, `cognito`는 Cognito 로그인입니다 | `dev` |

배포한 환경의 실제 값(계정 ID, ARN, 주소)은 git이 무시하는 `infra/env.local.sh`에만 둡니다.

## 프로젝트 구조

```text
agent/     # CMA 에이전트 정의와 시스템 prompt
infra/     # CloudFormation 템플릿 세 개와 Kubernetes 매니페스트
runner/    # tool runner 이미지
skills/    # 에이전트 세션에 마운트되는 Skill 폴더
web/       # 웹 서버, 화면(ui/), 앱 테스트(tests/)
scripts/   # 배포, 확인, 정리, 사용자 생성 스크립트와 그 테스트
tests/     # Claude Code 하네스 테스트
docs/      # 구성, 운영 절차, 확인 기록, 구현 참조
```

## 테스트

```bash
npm --prefix web test                 # 웹 서버와 화면 로직
cd web && CMA_UI_PLAYWRIGHT=<playwright-core 폴더> npm run test:browser   # 샘플 모드의 브라우저 테스트
bash scripts/tests/deploy.test.sh     # 배포 스크립트(scripts/tests/에 스크립트마다 하나)
bash skills/tests/test_scripts.sh     # Skill 스크립트
bash tests/run-all.sh                 # Claude Code 하네스(hook, 비밀 값 패턴, 구조)
scripts/check-identifiers.sh --all    # 환경 식별자가 커밋되지 않았는지 점검
```

## API 문서

웹 서버의 API는 세션 생성과 목록, 메시지 전송, 이벤트 스트림(SSE), 권한 확인 응답, 파일과 Skills 조회입니다. 요청과 응답, 오류 코드는 [docs/api-reference.md](docs/api-reference.md)에 있습니다.

## 기여 방법

1. 브랜치를 만듭니다(`git checkout -b feat/<이름>`).
2. 바꾼 곳의 테스트와 `scripts/check-identifiers.sh --all`을 통과시킵니다.
3. 영어 메시지로 커밋하고 Pull Request를 엽니다.

## 문서

- 처음 시작하는 순서: [docs/onboarding.md](docs/onboarding.md)
- 구성과 요청 흐름, 역할과 권한: [docs/architecture.md](docs/architecture.md)
- 계층별 구현 참조: [docs/reference/INDEX.md](docs/reference/INDEX.md)
- 결정 기록(ADR): [docs/decisions/](docs/decisions/)
- 변경 내역과 릴리스: [CHANGELOG.md](CHANGELOG.md), [GitHub Releases](https://github.com/whchoi98/cma/releases)
- 배포, 사용자 추가, Skill 추가, 문제 해결, 정리: [docs/runbook.md](docs/runbook.md)
- 배포하며 확인한 기록: [docs/verification/](docs/verification/)
- 설계: [docs/superpowers/specs/2026-12-10-cma-desk-design.md](docs/superpowers/specs/2026-12-10-cma-desk-design.md)
- 구현 계획: [docs/superpowers/plans/2026-12-10-cma-desk.md](docs/superpowers/plans/2026-12-10-cma-desk.md)
- 작업 규칙: [CLAUDE.md](CLAUDE.md)
