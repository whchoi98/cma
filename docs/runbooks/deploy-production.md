# Runbook: Deploy CMA Desk

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

## Overview

Deploy a change to the live CMA Desk environment with `scripts/deploy.sh`. This runbook is the entry point that `/deploy` follows. The full first-time order, the notes for each stage, and troubleshooting are in [docs/runbook.md](../runbook.md).

## When to Use

- A commit changed `web/` and the web server has to be redeployed.
- A stack template, the tool runner image, the Skills, or the agent definition changed and its stage has to be run again.

## Prerequisites

- AWS CLI 2, `kubectl` with a context for `icn-eks-01`, Docker (buildx), Node.js 24 or later, `jq`, `envsubst`
- Credentials that can update stacks in `ap-northeast-2` and `ap-northeast-1`
- `infra/env.local.sh` written by `scripts/preflight.sh --emit-env`
- The owner's approval for this deployment: every stage changes AWS resources.

## Procedure

Run every command from the repository root.

### 1. Check before deploying

```bash
git status --short                 # the web stage refuses uncommitted changes under web/
npm --prefix web test
scripts/deploy.sh status           # names, regions, and states of the three stacks
scripts/deploy.sh <stage> --dry-run  # for a stack stage: shows the change set and deletes it
```

### 2. Deploy the stage that changed

Run only the stage whose input changed. The stages, in first-time order:

| Stage | What it deploys |
|---|---|
| `core` | Seoul stack: repositories, bucket, table, roles, Seoul gateway, Cognito, secrets, ALB security group |
| `web-search` | Tokyo stack: web search gateway |
| `runner` | Tool runner image and the AgentCore Runtime (V2) |
| `skills` | `skills/` to S3 |
| `agent` | CMA agent; its ID goes to SSM |
| `web` | Web image, namespace, internal ALB |
| `edge` | VPC origin and CloudFront distribution |
| `callback` | CloudFront address into Cognito and the web server |

```bash
scripts/deploy.sh web              # the usual case: a committed change under web/
```

A change that spans several stages runs them in the order of the table. A change to the web server role, the agent definition and the web server together (uploads and the tools the page answers, 2026-12-12) is `core`, then `agent`, then `web`; the reasons are in [docs/runbook.md](../runbook.md) under "세 단계에 걸친 변경".

The web stage replaces Pods one at a time. A new Pod becomes ready after the ALB reports its target healthy, and a Pod being replaced keeps serving for 20 seconds before it stops.

### 3. Verify the deployed path

```bash
scripts/verify-web.sh && scripts/verify-edge.sh
```

After `core`, `runner`, `skills`, or `agent`, also run:

```bash
scripts/verify-core.sh && node scripts/smoke.mjs
```

## Verification

- [ ] `scripts/deploy.sh status` shows every stack in a `*_COMPLETE` state
- [ ] `scripts/verify-web.sh` and `scripts/verify-edge.sh` exit 0
- [ ] Pods run in private subnets only and the path is CloudFront, VPC origin, internal ALB, Pod; record the check in `docs/verification/deploy.md`

## Rollback

- A stack stage is not rolled back automatically (`--disable-rollback`): a failed update keeps what it made. Fix the template and run the same stage again.
- <!-- TODO: a tested rollback for a web deployment. The image tag is the hash of the last commit that changed web/, so going back means a new commit and another `scripts/deploy.sh web`; this path has not been run. -->
- `scripts/cleanup.sh <stage> --yes` cannot be undone and is not a rollback step. Run it only when the owner says so.

## Notes

- Last verified: 2026-12-10 (the full first-time order and a web redeploy; records in `docs/verification/deploy.md`)
- Rotate the origin verification value only with `scripts/deploy.sh rotate-origin`; see [docs/runbook.md](../runbook.md).

---

<a id="korean"></a>

# 한국어

## 개요

`scripts/deploy.sh`로 운영 중인 CMA Desk 환경에 변경을 배포합니다. 이 runbook은 `/deploy`가 따르는 진입점입니다. 처음 배포하는 전체 순서와 단계별 참고 사항, 문제 해결은 [docs/runbook.md](../runbook.md)에 있습니다.

## 사용 시점

- 커밋이 `web/`을 바꿔서 웹 서버를 다시 배포해야 할 때
- 스택 템플릿, tool runner 이미지, Skills, 에이전트 정의가 바뀌어서 그 단계를 다시 실행해야 할 때

## 사전 요구 사항

- AWS CLI 2, `icn-eks-01`에 접근하는 context가 있는 `kubectl`, Docker(buildx), Node.js 24 이상, `jq`, `envsubst`
- `ap-northeast-2`와 `ap-northeast-1`의 스택을 변경할 수 있는 자격 증명
- `scripts/preflight.sh --emit-env`로 만든 `infra/env.local.sh`
- 이번 배포에 대한 소유자의 승인: 모든 단계가 AWS 자원을 변경합니다.

## 절차

모든 명령은 저장소 최상위 폴더에서 실행합니다.

### 1. 배포 전 확인

```bash
git status --short                 # web 단계는 web/ 아래에 커밋하지 않은 변경이 있으면 거절함
npm --prefix web test
scripts/deploy.sh status           # 스택 세 개의 이름, 리전, 상태
scripts/deploy.sh <stage> --dry-run  # 스택 단계: 변경 세트를 보여 주고 삭제함
```

### 2. 바뀐 단계 배포

입력이 바뀐 단계만 실행합니다. 처음 배포할 때의 순서대로 적은 단계는 다음과 같습니다.

| 단계 | 배포하는 것 |
|---|---|
| `core` | 서울 스택: 저장소, 버킷, 테이블, 역할, 서울 게이트웨이, Cognito, 비밀, ALB 보안 그룹 |
| `web-search` | 도쿄 스택: 웹 검색 게이트웨이 |
| `runner` | tool runner 이미지와 AgentCore Runtime(V2) |
| `skills` | `skills/`를 S3에 올림 |
| `agent` | CMA 에이전트. ID를 SSM에 기록 |
| `web` | 웹 이미지, 네임스페이스, 내부 ALB |
| `edge` | VPC origin과 CloudFront 배포 |
| `callback` | CloudFront 주소를 Cognito와 웹 서버에 반영 |

```bash
scripts/deploy.sh web              # 가장 흔한 경우: web/ 아래의 커밋한 변경
```

여러 단계에 걸친 변경은 표의 순서대로 실행합니다. 웹 서버 역할, 에이전트 정의, 웹 서버를 함께 바꾼 변경(2026-12-12의 파일 올리기와 화면이 답하는 도구)은 `core`, `agent`, `web` 순서이고 이유는 [docs/runbook.md](../runbook.md)의 "세 단계에 걸친 변경"에 있습니다.

web 단계는 Pod를 하나씩 교체합니다. 새 Pod는 ALB가 대상을 정상으로 판정한 뒤에 준비 상태가 되고, 교체되는 Pod는 20초 동안 요청을 계속 처리한 뒤 종료합니다.

### 3. 배포된 경로 확인

```bash
scripts/verify-web.sh && scripts/verify-edge.sh
```

`core`, `runner`, `skills`, `agent` 뒤에는 다음도 실행합니다.

```bash
scripts/verify-core.sh && node scripts/smoke.mjs
```

## 검증

- [ ] `scripts/deploy.sh status`에서 모든 스택이 `*_COMPLETE` 상태
- [ ] `scripts/verify-web.sh`와 `scripts/verify-edge.sh`가 0으로 종료
- [ ] Pod가 private subnet에만 있고 경로가 CloudFront, VPC origin, 내부 ALB, Pod 순서임을 확인해 `docs/verification/deploy.md`에 기록

## 롤백

- 스택 단계는 자동으로 되돌리지 않습니다(`--disable-rollback`). 실패한 변경은 만든 것을 그대로 둡니다. 템플릿을 고친 뒤 같은 단계를 다시 실행합니다.
- <!-- TODO: 웹 배포를 되돌리는 절차를 실행해 보고 적는다. 이미지 태그가 web/을 마지막으로 바꾼 커밋의 해시라서, 이전으로 돌아가려면 새 커밋을 만들고 `scripts/deploy.sh web`을 다시 실행해야 한다. 이 경로는 실행해 본 적이 없다. -->
- `scripts/cleanup.sh <stage> --yes`는 되돌릴 수 없고 롤백 단계가 아닙니다. 소유자가 말할 때만 실행합니다.

## 참고

- 최종 검증일: 2026-12-10 (처음 배포하는 전체 순서와 웹 재배포. 기록은 `docs/verification/deploy.md`)
- origin 확인 값은 `scripts/deploy.sh rotate-origin`으로만 교체합니다. [docs/runbook.md](../runbook.md)를 참고합니다.
