# 배포 확인

웹 서버 이미지, `icn-eks-01`의 네임스페이스 `cma-desk`, 내부 ALB를 배포하고 확인한 기록이다. 확인한 날은 2026-12-10이고 시각은 UTC다. 식별자는 가렸다.

## 웹 이미지

`web/Dockerfile`은 두 단계로 빌드한다. 빌드 단계가 UI를 만들고, 실행 단계는 운영 의존성과 서버 파일과 `dist/`만 가진다. 기본 이미지 `node:24-bookworm-slim`은 다중 아키텍처 인덱스의 digest로 고정했다. 이미지 크기는 324 MB다.

| 확인 | 결과 |
| --- | --- |
| `DATA_MODE=sample`로 설정을 읽는다 | `sample` |
| 실행 사용자(`id -u`) | `65532` |
| 읽기 전용 루트 파일 시스템, capability 없음, 샘플 모드로 실행 | `/healthz` 200, `/` 200, `/sw.js`는 `Cache-Control: no-cache` |
| `SIGTERM`을 받은 뒤 종료까지 | 0.5초 |

이미지 태그는 `web/`을 마지막으로 바꾼 커밋의 짧은 해시다. 저장소에 같은 태그가 있으면 다시 빌드하지 않는다. `web/`에 커밋하지 않은 변경이 있으면 `scripts/deploy.sh web`은 배포하지 않는다.

## 배포 전 확인

`scripts/preflight.sh --allow-existing`을 12:15:37에 다시 실행했다. 모든 항목이 통과했고 노드와 subnet 항목은 아래와 같다.

```text
- [PASS] node pool 'general': 3 node subnet(s), none routes 0.0.0.0/0 to an internet gateway
- [PASS] 4 private subnets carry the internal-elb tag
- [PASS] cluster security group allows the shared backend group (sg-…fdb9) on port 8080
```

## manifest 검증

`scripts/deploy.sh web --dry-run`은 이미지를 빌드하지 않고 manifest만 클러스터에 확인한다. 네임스페이스가 없을 때는 서버가 그 안의 자원을 dry run으로 받지 못한다. 그래서 첫 배포 전에는 Namespace만 서버 dry run으로 확인하고 나머지 다섯 종류는 클러스터의 스키마로 엄격하게 검사했다(`--dry-run=client --validate=strict`).

```text
namespace/cma-desk created (server dry run)
serviceaccount/cma-desk-web created (dry run)
deployment.apps/cma-desk-web created (dry run)
service/cma-desk-web created (dry run)
poddisruptionbudget.policy/cma-desk-web created (dry run)
ingress.networking.k8s.io/cma-desk-web created (dry run)
```

배포한 뒤에는 여섯 종류 모두 서버 dry run을 통과했다.

```text
namespace/cma-desk unchanged (server dry run)
serviceaccount/cma-desk-web unchanged (server dry run)
deployment.apps/cma-desk-web unchanged (server dry run)
service/cma-desk-web unchanged (server dry run)
poddisruptionbudget.policy/cma-desk-web configured (server dry run)
ingress.networking.k8s.io/cma-desk-web unchanged (server dry run)
```

## 배포

`scripts/deploy.sh web`을 12:15:55에 실행했고 12:17:34에 끝났다. 이미지를 push하고, 자원 여섯 종류를 만들고, Deployment 롤아웃과 ALB 주소를 기다리는 데 99초가 걸렸다. Pod 2개가 `Running`이고 Ingress에 내부 ALB `cma-desk-icn-private`의 주소가 설정됐다.

Pod는 실제 모드(`DATA_MODE=live`, `AUTH_MODE=cognito`)로 시작했다. 서버는 요청을 받기 전에 SSM의 에이전트 ID와 Secrets Manager의 쿠키 키를 읽으므로, Pod가 준비 상태가 됐다는 것은 Pod Identity 자격 증명으로 두 값을 읽었다는 뜻이다. 이 시점의 `PUBLIC_BASE_URL`은 `https://pending.invalid`이고 CloudFront 배포 뒤에 다시 배포한다.

Pod 두 개는 서로 다른 영역에 배치됐다. `general` 노드 풀의 기존 노드에 CPU 여유가 없어서 Karpenter가 `ap-northeast-2d`에 `c6g.large` 온디맨드 노드 1개를 새로 만들었다(12:16:38).

## 찾아서 고친 결함

첫 배포 직후 확인에서 대상 2개 중 1개가 `Target.NotInUse`(대상이 ALB에 활성화되지 않은 영역에 있음) 상태였다.

- 원인: `scripts/preflight.sh`가 ALB의 subnet을 그 시점에 노드가 있던 영역(a, b, c)에서만 골랐다. Karpenter가 d 영역에 노드를 새로 만들자 그 노드의 Pod는 ALB의 요청을 받지 못했다.
- 수정: preflight는 `internal-elb` 태그가 있는 private subnet을 영역마다 하나씩 모두 고른다(4개 영역). 노드가 있는 영역이 ALB의 영역에 모두 포함되는지도 확인한다. `scripts/verify-web.sh`에는 Pod가 있는 영역을 ALB가 모두 포함하는지 보는 항목을 추가했다.
- 확인: 수정 전에는 추가한 항목과 대상 상태 항목이 실패했다(`Pods run in zones the ALB does not cover: ap-northeast-2d`, `1 of 2 targets are healthy`). subnet 4개로 다시 배포한 뒤 모두 통과했다.

## 배포 후 확인

`scripts/verify-web.sh`의 출력이다.

```text
# cma-desk web

Run at 2026-12-10T12:20:58Z.

- [PASS] 2 Pods are Running and ready
- [PASS] the Pods' nodes use 2 subnet(s) in 2 zone(s); none routes 0.0.0.0/0 to an internet gateway
- [PASS] ALB cma-desk-icn-private is internal and active
- [PASS] the ALB covers 4 zones, every zone that has a Pod among them
- [PASS] ALB security groups are the two named: the CMA Desk group (…1aa2) and the shared backend group (…fdb9)
- [PASS] 2 of 2 targets are healthy
- [PASS] listener HTTP:80 default action is a 403 fixed response
- [PASS] the only forwarding rule requires the header X-Origin-Verify
- [PASS] a request from a Pod to the ALB gets no answer within 5 seconds

Result: all checks passed.
```

마지막 항목은 클러스터 안에서도 ALB에 요청을 보낼 수 없다는 확인이다. ALB의 보안 그룹은 CloudFront VPC origin의 보안 그룹에서 오는 80번 포트만 허용한다. 이 요청은 5초 안에 응답을 받지 못해야 통과다. 이름을 찾지 못하거나 연결이 거부된 경우는 통과로 보지 않는다.

## CloudFront와 VPC origin

`scripts/deploy.sh edge`를 12:23:44에 실행했고 스택 `cma-desk-edge`는 12:29:52에 `CREATE_COMPLETE`가 됐다. VPC origin 생성에 2분 35초, 배포(distribution) 생성까지 합쳐 6분이 걸렸다.

이어서 `scripts/deploy.sh callback`을 12:30:02에 실행했다. `cma-desk-core`를 `PublicBaseUrl`에 CloudFront 주소를 설정해 다시 배포하고(`UPDATE_COMPLETE`, Cognito 클라이언트의 콜백과 로그아웃 주소 추가), 웹 서버를 같은 주소의 `PUBLIC_BASE_URL`로 다시 배포했다. 롤아웃은 12:33:17에 끝났다. 이미지는 저장소에 있는 태그를 그대로 썼다.

`scripts/verify-edge.sh`의 출력이다. CloudFront 주소는 출력하지 않는다.

```text
# cma-desk edge

Run at 2026-12-10T12:33:24Z. Stack status: CREATE_COMPLETE.

- [PASS] /healthz answers 200 through CloudFront
- [PASS] /api/me answers 401 with Cache-Control: no-store
- [PASS] /sw.js answers 200 with Cache-Control: no-cache
- [PASS] /manifest.webmanifest answers 200 with Cache-Control: no-cache
- [PASS] the script under /assets/ answers with Cache-Control: public, max-age=31536000, immutable
- [PASS] a repeated request for it is served from the CloudFront cache
- [PASS] an http:// request is redirected to https:// (301)
- [PASS] /auth/login answers 302 to the Cognito sign-in page, with this address as the callback
- [PASS] the page carries a Content-Security-Policy header

Result: all checks passed.
```

다시 배포한 뒤 `scripts/verify-web.sh`도 다시 실행했다(12:34:52). 아홉 항목이 모두 통과했고 대상 항목은 `2 of 2 targets are healthy (2 more draining after a rollout)`였다. 롤아웃으로 교체된 Pod는 등록 해제 대기 시간 동안 `draining` 상태로 남고 요청을 받지 않으므로 판정에서 제외한다.

### 클러스터의 자동 계측

다시 배포한 Pod에는 `icn-eks-01`의 CloudWatch Application Signals 자동 계측이 적용됐다. 클러스터의 CloudWatch 운영자가 Deployment의 Pod 템플릿에 `cloudwatch.aws.amazon.com/auto-annotate-*`와 `instrumentation.opentelemetry.io/inject-*` annotation을 추가했고, 새 Pod에 init 컨테이너 4개(java, nodejs, python, dotnet)와 `OTEL_*` 환경 변수가 추가됐다. 이 저장소의 manifest에는 없는 내용이고 공용 클러스터의 설정이므로 변경하지 않았다.

- 웹 서버는 계측이 적용된 상태로 위 확인을 모두 통과했다.
- 요청의 경로와 응답 코드, AWS SDK 호출이 같은 계정의 CloudWatch로 전송된다. 대화 내용은 요청 본문이므로 전송 대상이 아니다.
- Pod 안에서 `node`를 실행하면 계측 라이브러리의 안내 줄이 먼저 출력된다. `scripts/verify-web.sh`는 자기 결과 줄만 읽는다.
- 계측을 제외하려면 클러스터의 CloudWatch Observability 설정에서 이 네임스페이스를 제외해야 한다. 공용 설정이므로 클러스터 소유자가 정한다.

## 사용자 화면에서 한 확인

`scripts/verify-live.mjs`의 출력이다. 프로세스 메모리에만 있는 임의 암호로 임시 사용자 둘(`cma-desk-e2e-<임의 6자>`)을 만들어 CloudFront 주소에서 Cognito 로그인 화면으로 로그인했고 끝난 뒤 그 사용자와 세션을 지웠다. 주소, Cognito 도메인, 사용자 풀 ID는 출력에서 가린다.

```text
# cma-desk live

Run at 2026-12-10T12:47:48Z.

- [PASS] a new user signs in on the Cognito page and /api/me answers 200: 1.1 s from the first page to the prompt
- [PASS] the service worker is active and /api/ answers come from the network: the page comes from the worker after a reload, /api/me does not
- [PASS] Haiku 5.5 with ask permissions: bash asks first, 1 allows it, the result and an answer show: 1 question(s), 1 tool row(s), turn 5.3 s
- [PASS] the seoul-chart skill makes a PNG that the Files panel lists and downloads: 2 file(s), a PNG of 37114 bytes, turn 47 s
- [PASS] a stream without messages stays open for 90 seconds through CloudFront: one ready event, no error, still open after 90 s
- [PASS] another user gets 404 for the first user's session: the session, its events, files, stream and a message all answer 404
- [PASS] the sessions of the first user are deleted through the app: 2 session(s) deleted
- [PASS] after signing out /api/me answers 401: back on the sign-in screen
- [PASS] no temporary user is left in the user pool: 2 created and deleted, 2 session(s) deleted in all

Browser errors seen (9):
- Failed to load resource: the server responded with a status of 401 ()
- Failed to load resource: the server responded with a status of 404 ()

Result: all checks passed.
```

- Haiku 5.5 세션은 `/model haiku`로 만들었다. `ls` 요청에 권한 확인 상자가 나왔고 1번(한 번 허용)을 누른 뒤 결과 줄과 답이 나왔다. 이 호출은 웹 서버가 Pod Identity의 역할로 서명한 것이다.
- 메시지를 보내지 않은 스트림은 90초 동안 `ready` 한 번을 받고 끊기지 않았다. CloudFront의 origin 응답 대기(60초)보다 길다. 서버가 10초마다 보내는 주석 줄이 연결을 유지한다.
- `seoul-chart` Skill은 auto mode의 새 세션에서 실행했다. Files 영역에 파일 2개가 나왔고 그중 PNG 하나(37,114바이트)를 내려받아 형식을 확인했다.
- 브라우저 오류 9건은 로그인 전과 로그아웃 뒤의 `/api/me` 401, 다른 사용자로 확인한 404다. 확인 항목이 의도한 응답이다.
- 실행 뒤 세션 테이블의 세션 기록은 0건, 사용자 풀의 사용자는 0명이었다. 시연용 사용자는 `scripts/create-user.sh`로 따로 만든다.

확인하지 못한 것은 두 가지다. 앱 설치(PWA)와 실제 알림은 headless Chromium에서 확인할 수 없어 사용자의 기기에서 확인해야 한다.

### 확인 스크립트에서 고친 것

처음 두 번의 실행은 스크립트의 오류로 실패했다. 앱의 결함은 아니었다.

- AWS CLI 2.43.2에서 `--cli-input-json file:///dev/stdin`으로는 암호를 넘길 수 없었다. Node.js가 만든 자식 프로세스에서는 `/dev/stdin`을 열지 못했고(`[Errno 6] No such device or address`), 셸의 파이프에서는 올바른 JSON도 `Invalid JSON received`로 거절됐다. 두 스크립트 모두 `--password file:///dev/stdin`으로 바꿨다. 인자에는 경로만 있고 암호는 표준 입력으로 전달된다.
- `New session` 버튼은 세션을 바로 만든다. 세션을 만드는 약 1초 동안 보낸 첫 문장은 입력창으로 되돌아온다. 스크립트가 버튼을 누른 직후에 Enter를 눌러 메시지가 전송되지 않았다. 새 세션이 열린 것을 확인한 뒤에 보내도록 고쳤다.
- 화면이 서버의 설정(`/api/config`)을 받기 전에 입력한 `/model haiku`는 "알 수 없는 모델" 안내로 끝난다. 스크립트는 입력창 아래에 모델 이름이 나온 뒤에 입력한다.

### 실행 중에 있었던 Pod 교체

두 번째 실행 중(12:38:41) Karpenter가 노드를 통합하면서 Pod 하나를 내보냈다(`Evicted pod: Underutilized`). 새 Pod의 웹 서버는 23초 뒤(12:39:04)에 시작됐다. 그 사이 ALB의 5xx 응답과 대상 연결 오류는 CloudWatch 지표에 한 건도 없었다. 공유 클러스터에서는 배포와 무관하게 Pod가 교체된다.

## 배포 후 확인(사용자 화면 확인 뒤)

`scripts/verify-web.sh`를 다시 실행했다(12:49:44). Pod 2개는 2개 영역의 private subnet 노드에서 실행 중이고 그 subnet의 라우팅 테이블에는 인터넷 게이트웨이로 가는 기본 경로가 없다. 아홉 항목이 모두 통과했다.

```text
# cma-desk web

Run at 2026-12-10T12:49:44Z.

- [PASS] 2 Pods are Running and ready
- [PASS] the Pods' nodes use 2 subnet(s) in 2 zone(s); none routes 0.0.0.0/0 to an internet gateway
- [PASS] ALB cma-desk-icn-private is internal and active
- [PASS] the ALB covers 4 zones, every zone that has a Pod among them
- [PASS] ALB security groups are the two named: the CMA Desk group (…1aa2) and the shared backend group (…fdb9)
- [PASS] 2 of 2 targets are healthy
- [PASS] listener HTTP:80 default action is a 403 fixed response
- [PASS] the only forwarding rule requires the header X-Origin-Verify
- [PASS] a request from a Pod to the ALB gets no answer within 5 seconds

Result: all checks passed.
```

## Pod 교체와 요청

`icn-eks-01`의 Karpenter는 노드를 통합하면서 Pod를 내보낸다. 사용자 화면 확인 중에도 한 번 있었다(위의 "실행 중에 있었던 Pod 교체"). Pod가 교체되는 동안 요청이 실패하는지 측정했다. CloudFront 주소의 `/healthz`를 초당 5회쯤 요청하면서 `kubectl rollout restart`로 Pod 두 개를 교체했다.

| 구성 | 요청 | 실패 | 실패한 때 |
| --- | --- | --- | --- |
| 처음 구성(대기 없음, 유예 30초) | 1,313 | 6 (502 2건, 응답 없음 4건) | Pod를 종료한 순간(12:53:26, 12:53:45)에 502, 그 5초에서 6초 뒤에 응답 없음 |
| 종료 전 대기 20초와 readiness gate | 1,406 | 0 | 없음 (Pod 종료 12:58:16, 12:58:59) |

처음 구성에서는 Pod가 종료 신호를 받자마자 서버를 닫았고 ALB는 대상을 등록 해제하기 전까지 그 주소로 요청을 계속 보냈다. 응답 없는 요청은 `curl`의 대기 시간 5초를 채운 것이다.

고친 내용은 두 가지다(`infra/k8s/web.yaml`).

- 컨테이너에 `preStop`의 `sleep` 20초를 두고 `terminationGracePeriodSeconds`를 45초로 늘렸다. 종료할 Pod는 ALB가 대상을 등록 해제하는 동안 요청을 계속 처리한다.
- 네임스페이스에 `elbv2.k8s.aws/pod-readiness-gate-inject: enabled` 레이블을 붙였다. AWS Load Balancer Controller가 Pod에 readiness gate를 추가하고 새 Pod는 ALB가 대상을 정상으로 판정한 뒤에 준비 상태가 된다. 롤아웃이 그 전에 이전 Pod를 종료하지 않는다.

`scripts/verify-web.sh`에 이 두 가지를 확인하는 항목을 추가했다. 고치기 전에는 실패했고(`of 2 Pods, 0 wait 15 seconds or more before they stop and 0 have a readiness gate the ALB has passed`) 배포 뒤에는 통과했다(12:56:58, 열 항목 모두 통과). 롤아웃은 Pod 두 개에 110초쯤 걸린다.

교체되는 Pod에 열려 있던 스트림은 대기 시간이 끝나면 끊긴다. 화면이 다시 연결하고 빠진 이벤트를 목록으로 채운다. 다시 연결하는 동작은 화면 로직의 단위 테스트(`web/tests/connection.test.js`)로 확인했고 배포된 환경에서 Pod 교체와 함께 확인하지는 않았다.

## origin 확인 값 교체

CloudFront가 보내는 `X-Origin-Verify` 값을 서비스 중에 교체하는 절차를 만들고 실행해 확인했다.

처음 구성으로는 교체할 수 없었다. edge 스택은 비밀을 dynamic reference로 읽는데, CloudFormation은 reference의 문자열이 같으면 비밀 값이 바뀌어도 자원을 갱신하지 않는다(CloudFormation 사용 설명서의 dynamic reference 항목). ALB 규칙과 CloudFront의 값을 같은 순간에 바꿀 방법도 없어서 한쪽만 바뀐 동안에는 모든 요청이 403이 된다.

고친 내용은 세 가지다.

- `infra/edge.yaml`이 비밀의 버전 ID(`OriginVerifyVersion`)를 받아 reference에 지정한다. 값이 바뀌면 버전 ID가 바뀌고 그 변경이 CloudFront 배포를 갱신하게 한다.
- `scripts/deploy.sh web`은 edge 스택이 보내는 버전이 비밀의 현재 버전과 다르면 ALB 규칙에 두 값을 모두 설정한다. 같으면 현재 값만 설정한다.
- `scripts/deploy.sh rotate-origin`이 새 값 저장, `web`, `edge`, `web`을 순서대로 실행한다. 새 값은 출력하지 않는다.

실행 기록이다. CloudFront 주소의 `/healthz`를 초당 5회쯤 요청하면서 실행했다.

| 시각 | 단계 | 결과 |
| --- | --- | --- |
| 13:00:43 | `deploy.sh edge` (버전 ID를 지정하는 갱신, 값은 그대로) | 99초, `UPDATE_COMPLETE` |
| 13:02:24 | `deploy.sh rotate-origin` | 105초. 새 값 저장, ALB가 두 값을 받음, CloudFront가 새 값을 보냄, ALB가 새 값만 받음 |
| 13:04:09 | `verify-web.sh`, `verify-edge.sh` | 모든 항목 통과 |

13:00:44부터 13:05:26까지 보낸 요청 1,575건이 모두 200이었다. 끝난 뒤 비밀에는 `AWSCURRENT`와 `AWSPREVIOUS` 버전이 있고 edge 스택의 버전 ID는 현재 버전과 같고, ALB 규칙이 받는 값은 하나다. `scripts/verify-web.sh`는 규칙이 받는 값의 수를 세고(값은 읽지 않는다) 둘이면 교체가 끝나지 않은 것으로 보고 실패한다.

확인하지 않은 것: 이전 값을 붙인 요청이 교체 뒤에 거절되는지는 직접 보내 확인하지 못했다. ALB의 보안 그룹이 CloudFront VPC origin 밖의 요청을 받지 않기 때문이다. 규칙에 값이 하나만 남은 것으로 갈음했다.

## 코드 리뷰 뒤 수정과 확인

전체 변경을 새 검토자가 한 번 검토했다. 치명 등급의 지적은 없었고 네 가지를 고쳤다. 고치기 전에 실패하는 테스트를 먼저 썼다.

| 고친 것 | 재현 테스트 |
| --- | --- |
| `deploy.sh`의 `web` 단계가 실패를 감추고, 스택 조회 실패를 "없음"으로 읽고, ALB 규칙을 확인하지 않은 채 CloudFront를 바꾸던 것. 교체 중 일시 오류 하나로 모든 요청이 403이 될 수 있었다. | `scripts/tests/deploy.test.sh` 10건 중 7건이 고치기 전에 실패 |
| `check-identifiers.sh`가 한글 이름의 파일, NUL 바이트가 있는 파일, UTF-16 파일을 읽지 않고 통과시키던 것 | `scripts/tests/check-identifiers.test.sh`에 5건 추가, 고치기 전에 모두 실패 |
| 빈 줄이 길게 이어지는 도구 결과에서 미리보기 계산이 줄 수의 제곱에 비례해 걸리던 것 | `web/tests/format.test.js`: 줄바꿈 60,000개에 6,515 ms에서 2.4 ms |
| `KUBE_CONTEXT`가 빈 값이면 kubectl이 이 장비의 현재 context를 쓰던 것 | `deploy.test.sh`와 `cleanup.test.sh`에 1건씩 |

고친 뒤 실제 환경에서 다시 실행한 기록이다. CloudFront 주소의 `/healthz`를 초당 5회쯤 요청하면서 실행했다.

| 시각 | 단계 | 결과 |
| --- | --- | --- |
| 13:49:53 | `deploy.sh web` (이미지 `5811ad2` 빌드와 push, Pod 2개 교체) | 147초 |
| 13:52:20 | `verify-web.sh` | 열 항목 통과 |
| 13:52:38 | `deploy.sh rotate-origin` | 119초. ALB 규칙이 두 값을 받는 것을 확인한 뒤 CloudFront를 갱신했고 끝에 값이 하나인 것을 확인했다 |
| 13:54:37 | `verify-web.sh`, `verify-edge.sh` | 모든 항목 통과 |

13:49:53부터 13:55:25까지 보낸 요청 1,873건이 모두 200이었다.

확인하지 않은 것: 교체의 실패 경로(클러스터가 거절한 manifest, 규칙을 쓰지 않는 controller, 실패한 edge 갱신, 응답 없는 조회)는 가짜 CLI 테스트로만 확인했고 실제 환경에서 일으키지는 않았다.

## 사용자 풀의 암호 최소 길이 변경

2026-12-10에 사용자의 요청으로 사용자 풀의 암호 최소 길이를 12자에서 8자로 낮췄다. 대문자, 소문자, 숫자 조건은 그대로다. 바꾸기 전에는 관리자 API(`AdminSetUserPassword`)도 8자 암호를 `InvalidPasswordException`으로 거절했다.

| 시각 | 단계 | 결과 |
| --- | --- | --- |
| 14:18 | `deploy.sh core --dry-run` | 변경 세트에 `UserPool` 수정 한 건이 있고 교체는 없음 |
| 14:19:21 | `deploy.sh core` | 43초. 스택 `UPDATE_COMPLETE` |
| 14:20 | 사용자 풀 조회 | 최소 길이 8. 관리자만 사용자를 만드는 설정과 MFA 설정은 바뀌지 않음 |
| 14:21 | 시연 사용자의 암호 설정 | 사용자 상태 `CONFIRMED` |
| 14:23 | CloudFront 주소에서 headless 브라우저로 로그인 | 틀린 암호는 Cognito 화면에서 거절됨. 맞는 암호로 앱 화면이 표시되고 `/api/me`, `/api/sessions`, `/api/config`가 200 |

로그인 확인은 세션을 만들지 않았다. 시연 사용자의 이름과 암호는 저장소에 적지 않는다.

## 세션 사이의 격리 확인

2026-12-10에 CMA 세션 둘(A, B)을 만들어 둘 다 살아 있는 상태에서 `bash` 도구로 확인했다. 세션은 CMA에 직접 만들었고 확인 뒤 지웠다. 웹 Pod는 세션마다 만들어지지 않고 2개가 모든 사용자의 요청을 처리한다. 도구 실행 환경은 AgentCore Runtime이 세션마다 따로 만든다.

| 순서 | 세션 | 한 일 | 결과 |
| --- | --- | --- | --- |
| 1 | A | `/mnt/workspace`와 `/mnt/outputs`에 파일을 쓰고 `sleep` 프로세스를 남김 | 두 폴더에 파일이 있고 `sleep` 프로세스 1개, 가동 시간 111초 |
| 2 | B | A가 만든 것을 찾음 | 두 폴더가 비어 있고 A의 파일은 `No such file or directory`, `sleep` 프로세스 0개, 가동 시간 109초 |
| 3 | A | 자기 파일과 프로세스를 다시 확인 | 파일 내용이 그대로이고(B가 같은 이름으로 쓴 파일의 영향 없음) `sleep` 프로세스 1개, 가동 시간 122초 |

두 세션은 CPU 2개와 메모리 약 8 GB를 각각 보고 사용자 `nobody`로 실행한다. 2번의 가동 시간이 1번보다 짧으므로 두 세션의 시계가 다르다. 새 세션의 가동 시간이 110초쯤에서 시작하는 것은 V2 런타임이 준비해 둔 snapshot에서 microVM을 복원하기 때문으로 추정한다.

확인하지 않은 것: B의 컨테이너에서 S3 API로 A의 `outputs/<세션 ID>/`를 직접 읽는 시도는 하지 않았다. mount된 폴더로만 확인했다. 이 접근은 tool runner 역할의 정책이 세션 ID(`aws:AgentCoreRuntimeSourceSid`)로 막도록 되어 있다.

## 기능 추가 뒤의 배포와 확인 (2026-12-12)

할 일 목록, 질문, 계획 모드, 첨부, 새 명령을 더한 커밋(`afc02eb`)을 `core`, `agent`, `web` 순서로 배포하고 배포된 화면에서 확인했다. 확인하면서 찾은 결함 두 가지를 고쳐 `web`을 두 번 더 배포했다.

### 배포

| 단계 | 한 일 | 결과 |
| --- | --- | --- |
| `core` | 웹 서버 역할에 세션별 업로드 폴더(`outputs/<세션 ID>/uploads/`)의 `s3:PutObject` 문장 하나를 더했다. 변경 세트에는 `WebRole`과 `WebIdentity`가 `Modify`로 나왔고 교체되는 자원은 없었다. | 09:56(UTC)에 갱신을 시작해 `UPDATE_COMPLETE` |
| `agent` | 에이전트 `cma-desk`의 정의에 화면이 답하는 도구 셋과 시스템 프롬프트의 사용 규칙을 반영했다. | 에이전트 버전 2 |
| `web` | 이미지 `afc02eb`, `4a270d7`, `aeacc18`을 차례로 배포했다. 뒤의 둘은 아래 결함을 고친 커밋이다. | 세 번 모두 롤아웃이 끝났다. 첫 배포와 마지막 배포 뒤에 `scripts/verify-web.sh`와 `scripts/verify-edge.sh`를 실행했고 모든 항목이 통과했다 |

### 업로드 권한

`aws iam simulate-principal-policy`로 웹 서버 역할의 정책을 데이터 버킷의 경로별로 확인했다. 쓰기는 세션의 업로드 폴더에만 허용된다.

| 동작 | 버킷 안의 경로 | 결과 |
| --- | --- | --- |
| `s3:PutObject` | `outputs/<세션 ID>/uploads/notes.txt` | `allowed` |
| `s3:PutObject` | `outputs/<세션 ID>/chart.png` | `implicitDeny` |
| `s3:PutObject` | `skills/seoul-chart/SKILL.md` | `implicitDeny` |
| `s3:PutObject` | `uploads/notes.txt` | `implicitDeny` |
| `s3:DeleteObject` | `outputs/<세션 ID>/uploads/notes.txt` | `implicitDeny` |
| `s3:GetObject` | `outputs/<세션 ID>/chart.png` | `allowed` |

배포된 화면에서 올린 파일을 에이전트가 읽는 것은 아래 실행의 일곱째 항목이 확인한다. 이 업로드는 Pod Identity의 역할로 서명한 요청이다.

### 사용자 화면에서 한 확인

`scripts/verify-live.mjs`에 항목 네 개를 더해 13개로 실행했다. 더한 항목은 `TodoWrite`, 그림과 올린 파일, `AskUserQuestion`, 계획 모드이고 각각 새 Sonnet 5.5 세션에서 실행한다. 아래는 마지막 배포(`aeacc18`) 뒤의 출력이다.

```text
# cma-desk live

Run at 2026-12-12T11:16:38Z.

- [PASS] a new user signs in on the Cognito page and /api/me answers 200: 1.6 s from the first page to the prompt
- [PASS] the service worker is active and /api/ answers come from the network: the page comes from the worker after a reload, /api/me does not
- [PASS] Haiku 5.5 with ask permissions: bash asks first, 1 allows it, the result and an answer show: 1 question(s), 1 tool row(s), turn 5.8 s
- [PASS] the seoul-chart skill makes a PNG that the Files panel lists and downloads: 2 file(s), a PNG of 37188 bytes, turn 56 s
- [PASS] a stream without messages stays open for 90 seconds through CloudFront: one ready event, no error, still open after 90 s
- [PASS] TodoWrite is answered by the page: the task list shows and nothing is asked: 4 call(s), each answered once, 3 of 3 tasks done in the last list, turn 14.4 s
- [PASS] a picture goes with the message and the agent reads an uploaded file at /mnt/outputs/uploads: the code from the file and the colour are in the answer, turn 5.9 s
- [PASS] AskUserQuestion opens a question box and the chosen option reaches the agent: 4 options with the typed one, option 2 chosen and named in the answer, turn 6.0 s
- [PASS] plan mode: no bash, write or edit call before the plan is approved, and the file is written after: 0 writing calls before the approval, 1 after, plan-check.txt is in the files, 14.5 s with the approval
- [PASS] another user gets 404 for the first user's session: the session, its events, files, stream and a message all answer 404
- [PASS] the sessions of the first user are deleted through the app: 6 session(s) deleted
- [PASS] after signing out /api/me answers 401: back on the sign-in screen
- [PASS] no temporary user is left in the user pool: 2 created and deleted, 6 session(s) deleted in all

Browser errors seen (9):
- Failed to load resource: the server responded with a status of 401 ()
- Failed to load resource: the server responded with a status of 404 ()

Result: all checks passed.
```

- `TodoWrite`: auto mode 세션에서 대화상자 없이 목록이 표시됐다. 호출 4건에 결과가 한 번씩 전송됐고 마지막 목록의 3개가 모두 완료였다.
- 그림과 올린 파일: 64x64 빨간색 PNG를 메시지에 붙이고 임의의 코드가 든 `notes.txt`를 올렸다. 답에 그 코드와 그림의 색이 있었다.
- `AskUserQuestion`: 선택지 4개(직접 입력 포함)가 표시됐고 2번을 고르자 그 값이 답에 있었다.
- 계획 모드: 승인 전에 `bash`, `write`, `edit` 호출이 0건이었다. 1번(auto mode로 진행)을 누른 뒤 쓰기 호출 1건이 허용됐고 `plan-check.txt`가 세션의 파일 목록에 나왔다. 거절된 호출은 없었고 서버가 보낸 진행 지시는 사용자의 줄로 표시되지 않았다.
- 실행 뒤 임시 사용자 둘과 세션 6개가 삭제됐다. 확인용 세션이 `outputs/`에 남긴 파일은 버킷의 수명 주기 규칙이 7일 뒤에 지운다.

### 찾아서 고친 결함

이 실행은 네 번째다. 앞의 세 번은 다음 이유로 실패했다.

| 실행 (UTC) | 실패한 항목 | 원인 | 조치 |
| --- | --- | --- | --- |
| 10:05 | 그림과 올린 파일, 계획 모드 | 앱의 결함. 두 항목의 메시지가 `/mnt/...` 경로로 시작했고 화면이 이를 알 수 없는 명령으로 안내하며 보내지 않았다. 화면이 업로드한 파일의 경로를 프롬프트 맨 앞에 넣으므로 사용자도 같은 일을 겪는다. | 첫 낱말에 `/`가 한 번 더 있으면 명령으로 보지 않도록 고쳤다(`4a270d7`, `web/ui/commands.js`) |
| 10:05 | Haiku 5.5의 bash 확인 | 확인 항목의 오류. 빈 `/mnt/workspace`에서 `ls`의 출력이 없어 결과 줄에 출력 영역이 없었다. | 항목이 `echo` 명령을 실행하고 그 출력을 확인하도록 고쳤다 |
| 10:24, 10:28 | 계획 모드 | 앱의 결함. 승인이 도구 결과로만 전달되면 CMA의 `auto` 정책이 승인 뒤 첫 쓰기 호출을 거절했다. | 승인 결과 뒤에 진행 지시를 `user.message`로 보내도록 고쳤다(`aeacc18`). 테스트 결과는 `docs/verification/custom-tools.md`의 21번, 결정은 `docs/decisions/ADR-001-plan-approval-go-ahead-message.md`에 있다 |

두 결함 모두 샘플 모드의 브라우저 테스트가 찾지 못했다. 첫째는 테스트의 메시지 가운데 경로로 시작하는 것이 없었기 때문이고 둘째는 CMA의 정책 판단이 샘플 이벤트에 없기 때문이다. 첫째는 경로로 시작하는 메시지의 브라우저 테스트를 더했고 둘째는 `scripts/verify-live.mjs`의 계획 모드 항목이 배포 뒤에 확인한다.

### 확인하지 않은 것

- ask나 bypass 모드로 승인한 계획. 화면 확인은 auto mode로만 했다.
- GIF와 WebP 이미지, 10 MiB에 가까운 파일의 업로드.
- 앱 설치(PWA), 실제 알림, 휴대폰에서 키보드가 올라올 때의 화면 높이. headless Chromium으로는 확인할 수 없다.

## 세션 사이의 기억 배포와 확인 (2026-12-13)

사용자별 memory store와 `/memory` 화면을 더한 커밋(`66a746a`)을 `agent`, `web` 순서로 배포하고 배포된 화면에서 확인했다. 웹 서버 역할과 스택은 바꾸지 않았으므로 `core`는 배포하지 않았다. 배포 전 `scripts/deploy.sh status`에서 스택 셋은 `UPDATE_COMPLETE`, `CREATE_COMPLETE`, `UPDATE_COMPLETE`였다.

### 배포

| 단계 | 한 일 | 결과 |
| --- | --- | --- |
| `agent` | 에이전트 `cma-desk`의 정의에 memory toolset과 시스템 프롬프트의 "기억" 부분을 반영했다. | 02:40(UTC)에 에이전트 버전 3 |
| `web` | 이미지 `66a746a`를 배포했다. | 02:40:57에 시작해 02:43:45에 단계가 끝났다. Pod 둘이 하나씩 교체됐다 |

첫 새 Pod는 배치될 노드가 없어 02:41:27에 `FailedScheduling`이 한 번 기록됐고 Karpenter가 노드를 만든 뒤인 02:41:59에 배치됐다. 그동안 기존 Pod 둘(`aeacc18`)이 요청을 처리했다.

### 배포 후 확인

`scripts/verify-edge.sh`는 9개 항목이 모두 통과했다.

`scripts/verify-web.sh`는 두 번 실행했다. `web` 단계가 끝나고 11초 뒤인 02:43:56의 실행은 Pod를 3개로 세었고 마지막 항목(Pod에서 ALB로 보낸 요청)이 `could not run`으로 실패했다. 이 항목은 목록의 첫 Pod에서 요청을 실행하는데 Pod 목록은 이름순이고 종료 대기 중이던 기존 Pod의 이름이 새 Pod보다 앞이었다. 종료되는 컨테이너에서 명령이 실행되지 못한 것으로 추정한다. 기존 Pod가 없어진 뒤인 02:44:23의 실행에서는 10개 항목이 모두 통과했다. Pod 둘은 서브넷 2개, 가용 영역 2개에 있고 그 서브넷에는 인터넷 게이트웨이로 가는 기본 경로가 없다. ALB는 내부용이고 Pod에서 보낸 요청은 5초 안에 응답을 받지 못했다.

스크립트는 고치지 않았다. 롤아웃 직후에 실행해 이 항목만 실패하면 기존 Pod가 없어진 뒤 다시 실행한다.

### 사용자 화면에서 한 확인

`scripts/verify-live.mjs`에 memory 항목 두 개를 더해 15개로 실행했다. 첫 실행에서 모두 통과했다.

```text
# cma-desk live

Run at 2026-12-13T02:44:59Z.

- [PASS] a new user signs in on the Cognito page and /api/me answers 200: 1.7 s from the first page to the prompt
- [PASS] the service worker is active and /api/ answers come from the network: the page comes from the worker after a reload, /api/me does not
- [PASS] Haiku 5.5 with ask permissions: bash asks first, 1 allows it, the result and an answer show: 1 question(s), 1 tool row(s), turn 6.0 s
- [PASS] the seoul-chart skill makes a PNG that the Files panel lists and downloads: 2 file(s), a PNG of 41229 bytes, turn 60 s
- [PASS] a stream without messages stays open for 90 seconds through CloudFront: one ready event, no error, still open after 90 s
- [PASS] TodoWrite is answered by the page: the task list shows and nothing is asked: 4 call(s), each answered once, 3 of 3 tasks done in the last list, turn 13.4 s
- [PASS] a picture goes with the message and the agent reads an uploaded file at /mnt/outputs/uploads: the code from the file and the colour are in the answer, turn 7.1 s
- [PASS] AskUserQuestion opens a question box and the chosen option reaches the agent: 4 options with the typed one, option 2 chosen and named in the answer, turn 7.2 s
- [PASS] plan mode: no bash, write or edit call before the plan is approved, and the file is written after: 0 writing calls before the approval, 1 after, plan-check.txt is in the files, 15.6 s with the approval
- [PASS] memory: what one session saved a new session recalls, and /memory lists it: 1 writing call(s) in 8.2 s, the alias named by a new session in 7.0 s, /memory lists 1 memory(ies); add 201, taken path 409, edit 200, stale edit 409, delete 204
- [PASS] another user gets 404 for the first user's session and memory: the session, its events, files, stream and a message all answer 404; so do reading and deleting the memory, and the other user's own list is empty
- [PASS] the sessions of the first user are deleted through the app: 8 session(s) deleted
- [PASS] the memory of the first user is deleted through the app: 1 memory(ies) deleted with the store
- [PASS] after signing out /api/me answers 401: back on the sign-in screen
- [PASS] no temporary user is left in the user pool: 2 created and deleted, 8 session(s) deleted in all

Browser errors seen (14):
- Failed to load resource: the server responded with a status of 401 ()
- Failed to load resource: the server responded with a status of 409 ()
- Failed to load resource: the server responded with a status of 404 ()

Result: all checks passed.
```

- 기억: Sonnet 5.5 세션에 임의의 별칭을 기억하게 했다. 쓰는 memory 도구 호출 1건이 확인 없이 허용됐고 새 세션이 그 별칭을 답했다. 대화에는 store ID가 표시되지 않았고 `/memory` 목록에 1건이 나왔다.
- 웹 서버 역할의 memory 호출: 화면이 보내는 요청을 로그인한 사용자로 한 번씩 보냈다. 추가 201, 같은 경로에 추가 409, 수정 200, 지난 `sha`로 수정 409, 삭제 204다. 배포 전에는 개발 서버의 자격 증명으로만 확인했던 호출이다(`docs/verification/memory-store.md`의 "웹 서버 역할의 권한").
- 격리: 다른 사용자는 첫 사용자의 memory를 읽는 요청과 지우는 요청에 404를 받았고 자기 목록은 비어 있었다.
- 브라우저 오류 14건은 401, 409, 404 응답 세 종류이고 다른 오류는 없었다. 세 가지 모두 확인 항목이 받으려고 보낸 요청의 응답이다(로그인하지 않은 `/api/me`, 같은 경로와 지난 `sha`의 요청, 다른 사용자의 요청).
- 실행 뒤 임시 사용자 둘, 세션 8개, 첫 사용자의 store가 삭제됐다. `scripts/cleanup.sh memory`(삭제 없이 목록만 출력)는 store 0개와 기록 0개를 보고했다.

### 배포 전에 만든 세션

배포 전에 만든 세션은 store가 없고 도구 목록에 memory toolset이 없다. 새 웹 서버는 그런 세션에도 권한 모드를 바꿀 때 toolset이 든 도구 목록을 보낸다. 배포한 뒤에 이 경우를 확인하지 않은 것을 알았고 같은 조건의 임시 세션으로 측정했다(`scripts/spike/25-memory-older-session.mjs`). 갱신은 받아들여졌고 그 뒤의 턴은 memory 도구 호출 없이 `end_turn`으로 끝났다. 표는 `docs/verification/memory-store.md`의 "배포 전에 만든 세션 (25)"에 있다.

### 확인하지 않은 것

- 배포 전에 실제로 만든 세션. 위 측정은 같은 조건으로 새로 만든 임시 세션이다. 사용자의 기존 세션은 열지 않았다.
- Opus 5.5와 Haiku 5.5 세션의 memory 도구. 확인은 Sonnet 5.5로만 했다.
- 권한 모드별 memory 도구. 확인 항목은 화면이 그때 쓰던 모드의 세션 둘로만 실행했고 어느 모드였는지는 기록하지 않는다.
- `/memory` 대화상자의 버튼으로 한 추가, 수정, 삭제. 배포된 화면에서는 목록이 표시되는 것만 보았고 추가, 수정, 삭제는 대화상자가 보내는 것과 같은 요청을 직접 보냈다. 대화상자의 동작은 샘플 모드의 브라우저 테스트가 확인한다.
- memory가 많은 store(2,000개 한도에 가까운 경우)의 목록 응답 시간.

## 복사 버튼과 웹 검색 규칙의 배포와 확인 (2026-12-13)

답 아래의 복사 버튼을 더한 커밋(`9befcb6`)과 시스템 프롬프트의 "웹 검색" 규칙을 고친 커밋(`e1477cb`)을 `agent`, `web` 순서로 배포하고 배포된 화면에서 확인했다. 스택과 역할은 바꾸지 않았으므로 `core`와 `edge`는 배포하지 않았다. `scripts/deploy.sh status`에서 스택 셋은 `UPDATE_COMPLETE`, `CREATE_COMPLETE`, `UPDATE_COMPLETE`였다. 배포 전인 06:24:21(UTC)의 `scripts/verify-web.sh`는 10개 항목이 모두 통과했다.

### 배포

| 단계 | 한 일 | 결과 |
| --- | --- | --- |
| `agent` | 에이전트 `cma-desk`의 시스템 프롬프트에 새 "웹 검색" 규칙을 반영했다. | 06:24:55(UTC)에 에이전트 버전 4. 설정된 프롬프트는 저장소의 `agent/system-prompt.md`와 같다(파일 끝의 줄바꿈 하나만 다르다) |
| `web` | 이미지 `e1477cb`를 배포했다. | 06:25:05에 시작해 06:27:44에 단계가 끝났다. Pod 둘이 하나씩 교체됐다 |

첫 새 Pod는 배치될 노드가 없어 06:25:15와 06:25:37에 `FailedScheduling`이 기록됐고 Karpenter가 노드를 만든 뒤인 06:26:07에 배치됐다. 그동안 기존 Pod 둘(`66a746a`)이 요청을 처리했다.

06:33:21에 Karpenter가 그 Pod를 `Underutilized`로 내보냈다. 06:25에 만든 노드를 다시 정리한 것으로 추정한다. 대신할 Pod는 06:33:22에 기존 노드에서 시작했다. 이때는 아래의 `scripts/verify-live.mjs`가 실행 중이었고(06:31:23 시작) 16개 항목이 모두 통과했다. 메시지가 없는 스트림을 90초 동안 열어 두는 항목도 통과했다.

### 배포 후 확인

| 확인 | 시각(UTC) | 결과 |
| --- | --- | --- |
| `scripts/verify-edge.sh` | 06:27:55 | 9개 항목 통과 |
| `scripts/verify-web.sh` | 06:27:56 | 10개 중 9개 통과. Pod를 3개로 세었고 마지막 항목(Pod에서 ALB로 보낸 요청)이 `could not run`으로 실패했다 |
| `scripts/verify-core.sh` | 06:28:18 | 8개 항목 통과 |
| `scripts/verify-web.sh` | 06:30:23 | 10개 항목 통과 |
| `scripts/verify-web.sh` | 06:36:35 | 10개 항목 통과. Karpenter가 Pod를 교체한 뒤의 실행이다 |
| `scripts/verify-edge.sh` | 06:36:57 | 9개 항목 통과 |

06:27:56의 실패는 앞 배포의 기록과 같은 경우다. `web` 단계가 끝나고 12초 뒤여서 종료 대기 중인 기존 Pod가 목록에 남아 있었다. 마지막 실행에서 Pod 둘은 서브넷 2개, 가용 영역 2개에 있고 그 서브넷에는 인터넷 게이트웨이로 가는 기본 경로가 없다. ALB는 내부용이고 대상 2개가 모두 정상이며 Pod에서 보낸 요청은 5초 안에 응답을 받지 못했다.

`node scripts/smoke.mjs`는 17개 항목이 모두 통과했다. Opus 5.5, Sonnet 5.5, Haiku 5.5 세션이 웹 검색을 한 번씩 호출했고 답에는 검색 결과의 주소가 4개, 3개, 2개 인용됐다. 도구 오류는 없었고 만든 세션 4개는 삭제됐다.

### 사용자 화면에서 한 확인

`scripts/verify-live.mjs`에 복사 버튼 항목을 더해 16개로 실행했다. 첫 실행에서 모두 통과했다.

```text
# cma-desk live

Run at 2026-12-13T06:31:23Z.

- [PASS] a new user signs in on the Cognito page and /api/me answers 200: 1.8 s from the first page to the prompt
- [PASS] the service worker is active and /api/ answers come from the network: the page comes from the worker after a reload, /api/me does not
- [PASS] Haiku 5.5 with ask permissions: bash asks first, 1 allows it, the result and an answer show: 1 question(s), 1 tool row(s), turn 6.6 s
- [PASS] the Copy button under an answer puts that answer on the clipboard: 54 characters, the same as the answer in the event list
- [PASS] the seoul-chart skill makes a PNG that the Files panel lists and downloads: 2 file(s), a PNG of 34690 bytes, turn 52 s
- [PASS] a stream without messages stays open for 90 seconds through CloudFront: one ready event, no error, still open after 90 s
- [PASS] TodoWrite is answered by the page: the task list shows and nothing is asked: 4 call(s), each answered once, 3 of 3 tasks done in the last list, turn 14.6 s
- [PASS] a picture goes with the message and the agent reads an uploaded file at /mnt/outputs/uploads: the code from the file and the colour are in the answer, turn 7.2 s
- [PASS] AskUserQuestion opens a question box and the chosen option reaches the agent: 4 options with the typed one, option 2 chosen and named in the answer, turn 8.1 s
- [PASS] plan mode: no bash, write or edit call before the plan is approved, and the file is written after: 0 writing calls before the approval, 1 after, plan-check.txt is in the files, 15.8 s with the approval
- [PASS] memory: what one session saved a new session recalls, and /memory lists it: 1 writing call(s) in 10.4 s, the alias named by a new session in 7.0 s, /memory lists 1 memory(ies); add 201, taken path 409, edit 200, stale edit 409, delete 204
- [PASS] another user gets 404 for the first user's session and memory: the session, its events, files, stream and a message all answer 404; so do reading and deleting the memory, and the other user's own list is empty
- [PASS] the sessions of the first user are deleted through the app: 8 session(s) deleted
- [PASS] the memory of the first user is deleted through the app: 1 memory(ies) deleted with the store
- [PASS] after signing out /api/me answers 401: back on the sign-in screen
- [PASS] no temporary user is left in the user pool: 2 created and deleted, 8 session(s) deleted in all

Browser errors seen (14):
- Failed to load resource: the server responded with a status of 401 ()
- Failed to load resource: the server responded with a status of 409 ()
- Failed to load resource: the server responded with a status of 404 ()

Result: all checks passed.
```

- 복사: 답 아래의 복사 버튼을 누른 뒤 클립보드의 글 54자가 이벤트 목록에 있는 그 답과 같았다. 브라우저는 클립보드 권한을 허용한 Chromium이다.
- 브라우저 오류 14건은 401, 409, 404 응답 세 종류이고 다른 오류는 없었다. 세 가지 모두 확인 항목이 받으려고 보낸 요청의 응답이다.
- 실행 뒤 임시 사용자 둘, 세션 8개, 첫 사용자의 store가 삭제됐다.
- `scripts/cleanup.sh memory`(삭제 없이 목록만 출력)는 store 1개와 기록 1개를 보고했다. 이 store는 03:22:49에 만들어졌다. 확인 항목이 만든 것이 아니고 앱을 쓴 사용자의 것으로 추정한다. 내용은 조회하지 않았다.

### 운영 중인 에이전트의 웹 검색

`scripts/spike/26-web-search-language.mjs`에 `live` 방식을 더해 운영 중인 에이전트(버전 4)로 질문 다섯 개를 실행했다. 임시 에이전트를 만들지 않고 웹 서버와 같은 요청으로 세션을 만든다. 모델은 Sonnet 5.5이고 도구는 모두 허용했다.

- 검색 11번에 결과 115건이 왔다. 일본어 제목은 7건(6%), 가나가 있는 결과는 8건(7%), 한국어 제목은 25건(22%)이다. 검색 호출의 오류는 없었다.
- 검색 11번 가운데 7번이 한국 사이트 필터를 썼다.
- 답 5건에 일본어 글자가 없었고 5건 모두에 출처 목록이 있었다. 웹 검색을 쓴 질문 네 개의 평균 시간은 29.6초다.
- 만든 세션 5개는 삭제됐다.

임시 에이전트로 측정한 값과의 비교는 `docs/verification/web-search.md`에 있다.

### 확인하면서 알게 된 것

CMA의 memory store 목록 응답에는 `metadata`가 없었다. 응답의 필드는 `id`, `type`, `resource_arn`, `created_at`, `updated_at`, `archived_at`, `created_by_me`, `name`이다. `scripts/cleanup.sh memory`는 목록의 store를 이름과 `metadata.app`으로 고르므로 목록만으로는 앱의 store를 찾지 못한다. 지금은 세션 테이블의 기록을 따라 하나씩 조회한 store만 센다. 기록이 없어진 store는 이 스크립트가 찾지 못한다. 스크립트는 고치지 않았다.

### 확인하지 않은 것

- 실제 휴대폰과 Chromium이 아닌 브라우저(Safari, Firefox)의 복사 버튼.
- 운영 중인 에이전트의 측정은 Sonnet 5.5로 한 번 했다. Opus 5.5와 Haiku 5.5는 `smoke.mjs`의 질문 하나에서 검색을 한 번씩 호출한 것만 확인했다.
- 배포 전에 만든 세션이 새 규칙을 따르는지. 사용자의 기존 세션은 열지 않았다.
- 화면의 도구 줄. 검색이 돌려준 제목을 그대로 보여 주므로 결과에 일본어 페이지가 있으면 그 제목이 표시된다.
