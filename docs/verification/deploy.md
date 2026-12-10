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
