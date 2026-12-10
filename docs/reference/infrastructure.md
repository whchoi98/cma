# Infrastructure / 인프라 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
Two container images and one Kubernetes manifest make up the runtime. The web server runs as two Pods in private subnets of the existing cluster `icn-eks-01`, behind an internal ALB, and CloudFront is the only public entry. The tool runner image runs inside the AgentCore Runtime `cma_desk_runner`, one container per agent session.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Web image | `web/Dockerfile` | Two-stage build on a Node.js 24 base image pinned by digest. The run stage holds the production dependencies, the server files and the built screen, and runs as user 65532. |
| Web build context | `web/.dockerignore` | Keeps `node_modules`, `dist`, the tests, `.env*` files and logs out of the build context. |
| Tool runner image | `runner/Dockerfile` | Adds Python 3, pandas, matplotlib, Nanum fonts, curl, jq and ripgrep to the AWS tool runner base image and keeps the base user and entrypoint. |
| Tool runner build | `runner/build.sh` | Downloads the AWS bundle, checks the SHA-256 of its binary, and builds the base image and the final image for `linux/arm64`. With `--push` it pushes to ECR. |
| Web workload | `infra/k8s/web.yaml` | Namespace, service account, Deployment, Service, PodDisruptionBudget and the Ingress that creates the internal ALB. |
| Deployment script | `scripts/deploy.sh` | The `runner` and `web` stages build and push the images and apply the manifest. |
| Preflight | `scripts/preflight.sh` | Read-only checks before a deployment. `--emit-env` prints the real IDs that go into the gitignored `infra/env.local.sh`. |
| Web path check | `scripts/verify-web.sh` | Checks the deployed Pods, the internal ALB and the path between them. Read-only except one request sent from inside a Pod. |
| Public path check | `scripts/verify-edge.sh` | Checks the path from CloudFront through the VPC origin and the internal ALB to the Pods with anonymous GET requests. |
| Cleanup | `scripts/cleanup.sh` | Counts what it would delete and deletes only with `--yes`. |

### 3. Key Decisions
- Pods run only on private-subnet nodes of the `general` node pool (arm64), and the ALB is internal. The path from outside is CloudFront, VPC origin, internal ALB, Pod, and the ALB answers 403 to a request without the right `X-Origin-Verify` value.
- A Pod replacement must not fail a request, because Karpenter on `icn-eks-01` replaces Pods at any time. A namespace label turns on the readiness gate of the AWS Load Balancer Controller, the rollout uses `maxUnavailable: 0`, and a stopping Pod keeps serving for 20 seconds (`preStop`) inside a 45-second grace period. In the measurement recorded in `docs/verification/deploy.md`, 6 of 1,313 requests failed without the wait and the gate and none of 1,406 failed with them.
- An image tag comes from the inputs of the image. The web tag is the hash of the last commit that changed `web/`, so the `web` stage refuses uncommitted changes there. The tool runner tag is the first 12 characters of a hash of the build inputs. Both repositories have immutable tags, and a tag that already exists is not built again.
- The filled manifest is never written to a file. `scripts/deploy.sh web` fills `infra/k8s/web.yaml` with `envsubst` and pipes the result to `kubectl`, because the result holds the origin check value and environment identifiers.
- The web container runs as a non-root user with a read-only root file system and every Linux capability dropped. The tool runner image keeps the user and entrypoint of the base image, because the container starts as root to mount the S3 folders and then runs tools as user 65534.
- The keep-alive timeout of the server (125 seconds) is longer than the idle timeout of the ALB (120 seconds). On `SIGTERM` the server tells open event streams to end and closes within 25 seconds.

### 4. Code Pointers
- `infra/k8s/web.yaml` -- the Deployment (probes, `preStop`, spread by zone, security context) and the Ingress annotations that define the ALB
- `web/Dockerfile` -- the two build stages and the files copied into the run stage
- `runner/Dockerfile` -- the packages and fonts added to the AWS base image
- `runner/build.sh` -- the bundle download, the checksum check and how the image tag is computed
- `scripts/deploy.sh` -- the `runner` and `web` stages: build, push, `envsubst`, `kubectl apply`, rollout wait
- `scripts/verify-web.sh` -- the checks to run after the `web` stage
- `docs/verification/deploy.md` -- the recorded deployment checks, including the Pod replacement measurement

### 5. Cross-references
- Related modules: [IaC](iac.md) for the stacks around the cluster, [Security](security.md) for the entry path and the roles, [API](api.md) for the server inside the web image, [Agent · LLM](agent-llm.md) for what runs in the tool runner
- Related ADRs: none recorded yet. `docs/decisions/` holds only `docs/decisions/.template.md`, and the reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`, `docs/runbooks/deploy-production.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
실행 환경은 컨테이너 이미지 두 개와 Kubernetes 매니페스트 하나로 구성됩니다. 웹 서버는 기존 클러스터 `icn-eks-01`의 private subnet에서 Pod 두 개로 실행되고 내부 ALB 뒤에 있으며 외부 진입점은 CloudFront 하나입니다. tool runner 이미지는 AgentCore Runtime `cma_desk_runner` 안에서 에이전트 세션마다 컨테이너 하나로 실행됩니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 웹 이미지 | `web/Dockerfile` | digest로 고정한 Node.js 24 이미지에서 두 단계로 빌드합니다. 실행 단계에는 운영 의존성, 서버 파일, 빌드한 화면만 복사하고 사용자 65532로 실행합니다. |
| 웹 빌드 컨텍스트 | `web/.dockerignore` | `node_modules`, `dist`, 테스트, `.env*` 파일, 로그를 빌드 컨텍스트에서 제외합니다. |
| tool runner 이미지 | `runner/Dockerfile` | AWS의 tool runner 기본 이미지에 Python 3, pandas, matplotlib, 나눔 글꼴, curl, jq, ripgrep을 추가하고 기본 이미지의 사용자와 entrypoint를 그대로 둡니다. |
| tool runner 빌드 | `runner/build.sh` | AWS 번들을 내려받아 바이너리의 SHA-256을 확인하고 기본 이미지와 최종 이미지를 `linux/arm64`로 빌드합니다. `--push`를 주면 ECR에 올립니다. |
| 웹 워크로드 | `infra/k8s/web.yaml` | 네임스페이스, 서비스 어카운트, Deployment, Service, PodDisruptionBudget과 내부 ALB를 만드는 Ingress를 정의합니다. |
| 배포 스크립트 | `scripts/deploy.sh` | `runner`와 `web` 단계가 이미지를 빌드해 올리고 매니페스트를 적용합니다. |
| 사전 점검 | `scripts/preflight.sh` | 배포 전에 읽기 전용으로 점검합니다. `--emit-env`는 gitignore된 `infra/env.local.sh`에 기록할 실제 ID를 출력합니다. |
| 웹 경로 확인 | `scripts/verify-web.sh` | 배포된 Pod, 내부 ALB, 둘 사이의 경로를 확인합니다. Pod 안에서 보내는 요청 하나 외에는 읽기 전용입니다. |
| 공개 경로 확인 | `scripts/verify-edge.sh` | CloudFront, VPC origin, 내부 ALB, Pod로 이어지는 경로를 익명 GET 요청으로 확인합니다. |
| 정리 | `scripts/cleanup.sh` | 지울 대상의 수만 출력하고 `--yes`를 줄 때만 지웁니다. |

### 3. 주요 결정
- Pod는 `general` 노드 풀(arm64)의 private subnet 노드에서만 실행되고 ALB는 내부용입니다. 외부 접속 경로는 CloudFront, VPC origin, 내부 ALB, Pod 순서이며 ALB는 `X-Origin-Verify` 값이 맞지 않는 요청에 403으로 답합니다.
- Pod가 교체되는 동안 요청이 실패하지 않아야 합니다. `icn-eks-01`의 Karpenter가 Pod를 언제든 교체하기 때문입니다. 네임스페이스 레이블로 AWS Load Balancer Controller의 readiness gate를 활성화하고 롤아웃은 `maxUnavailable: 0`으로 진행하며 종료할 Pod는 유예 시간 45초 안에서 20초 동안 요청을 계속 처리합니다(`preStop`). `docs/verification/deploy.md`에 기록한 측정에서 대기와 gate가 없을 때는 1,313건 중 6건이 실패했고 둘을 적용한 뒤에는 1,406건 중 실패가 없었습니다.
- 이미지 태그는 그 이미지를 만든 입력에서 정합니다. 웹 이미지의 태그는 `web/`을 마지막으로 바꾼 커밋의 해시이므로 `web` 단계는 커밋하지 않은 변경이 있으면 거절합니다. tool runner 이미지의 태그는 빌드 입력을 해시한 값의 앞 12자입니다. 두 저장소 모두 태그를 바꿀 수 없고 이미 있는 태그는 다시 빌드하지 않습니다.
- 값을 채운 매니페스트는 파일로 쓰지 않습니다. `scripts/deploy.sh web`이 `infra/k8s/web.yaml`을 `envsubst`로 채워 `kubectl`에 바로 전달합니다. 결과에 origin 확인 값과 환경 식별자가 있기 때문입니다.
- 웹 컨테이너는 root가 아닌 사용자로 실행되고 루트 파일 시스템은 읽기 전용이며 Linux capability를 모두 제거합니다. tool runner 이미지는 기본 이미지의 사용자와 entrypoint를 그대로 둡니다. 컨테이너가 root로 시작해 S3 폴더를 마운트한 뒤 도구는 사용자 65534로 실행하기 때문입니다.
- 서버의 keep-alive 시간(125초)은 ALB의 유휴 시간(120초)보다 깁니다. `SIGTERM`을 받으면 서버는 열려 있는 이벤트 스트림에 종료를 알리고 25초 안에 닫습니다.

### 4. 코드 포인터
- `infra/k8s/web.yaml` -- Deployment(probe, `preStop`, 영역별 분산, security context)와 ALB를 정의하는 Ingress annotation
- `web/Dockerfile` -- 두 빌드 단계와 실행 단계에 복사하는 파일
- `runner/Dockerfile` -- AWS 기본 이미지에 추가하는 패키지와 글꼴
- `runner/build.sh` -- 번들 내려받기, 체크섬 확인, 이미지 태그를 계산하는 방법
- `scripts/deploy.sh` -- `runner`와 `web` 단계의 빌드, push, `envsubst`, `kubectl apply`, 롤아웃 대기
- `scripts/verify-web.sh` -- `web` 단계 뒤에 실행하는 확인 항목
- `docs/verification/deploy.md` -- Pod 교체 측정을 포함한 배포 확인 기록

### 5. 상호 참조
- 관련 모듈: 클러스터 밖의 자원을 정의하는 스택은 [IaC](iac.md), 진입 경로와 역할은 [보안](security.md), 웹 이미지 안의 서버는 [API](api.md), tool runner에서 실행되는 것은 [Agent · LLM](agent-llm.md)에 있습니다.
- 관련 ADR: 아직 기록한 ADR이 없습니다. `docs/decisions/`에는 `docs/decisions/.template.md`만 있고 설계의 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`, `docs/runbooks/deploy-production.md`
