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

`scripts/verify-live.mjs`의 출력이다. 프로세스 메모리에만 있는 임의 암호로 임시 사용자 둘(`cma-desk-e2e-<임의 6자>`)을 만들어 CloudFront 주소에서 Cognito 로그인 화면으로 로그인했고, 끝난 뒤 그 사용자와 세션을 지웠다. 주소, Cognito 도메인, 사용자 풀 ID는 출력에서 가린다.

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

`scripts/verify-web.sh`를 다시 실행했다(12:49:44). Pod 2개는 2개 영역의 private subnet 노드에서 실행 중이고, 그 subnet의 라우팅 테이블에는 인터넷 게이트웨이로 가는 기본 경로가 없다. 아홉 항목이 모두 통과했다.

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
