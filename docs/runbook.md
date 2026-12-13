# 운영 절차

CMA Desk를 배포하고 운영하고 정리하는 절차다. 명령은 모두 저장소 최상위 폴더에서 실행한다. 구성은 `docs/architecture.md`, 배포할 때 확인한 기록은 `docs/verification/`에 있다.

## 준비물

- AWS CLI 2, `kubectl`(`icn-eks-01`에 접근하는 context), Docker(buildx), Node.js 24 이상, `jq`, `envsubst`
- 서울(`ap-northeast-2`)과 도쿄(`ap-northeast-1`)에 스택을 만들 수 있는 자격 증명
- `cd web && npm ci`(배포 스크립트의 Node.js 프로그램이 `web/`의 SDK를 쓴다)
- 화면 확인용 `playwright-core` 폴더(`scripts/verify-live.mjs`와 브라우저 테스트가 `CMA_UI_PLAYWRIGHT`로 받는다)

저장소를 새로 받았으면 `git config core.hooksPath .githooks`를 한 번 실행한다. 커밋할 때마다 환경 식별자 점검(`scripts/check-identifiers.sh`)이 실행된다.

## 처음 배포하는 순서

단계마다 `--dry-run`을 붙이면 변경 세트만 만들어 보여 주고 지운다. 스택은 실패해도 지우지 않는다(`--disable-rollback`). 템플릿을 고친 뒤 같은 명령을 다시 실행한다.

```bash
scripts/preflight.sh                                  # 읽기 전용 점검
scripts/preflight.sh --emit-env > infra/env.local.sh  # 실제 ID를 gitignore된 파일에 기록
scripts/deploy.sh core          # 1. 서울: 저장소, 버킷, 테이블, 역할, 서울 게이트웨이, Cognito, 비밀, ALB 보안 그룹
scripts/deploy.sh web-search    # 2. 도쿄: 웹 검색 게이트웨이
scripts/deploy.sh runner        # 3. tool runner 이미지와 AgentCore Runtime(V2)
scripts/deploy.sh skills        # 4. skills/를 S3에 올림
scripts/deploy.sh agent         # 5. CMA 에이전트, ID를 SSM에 기록
scripts/verify-core.sh && node scripts/smoke.mjs
scripts/deploy.sh web           # 6. 웹 이미지, 네임스페이스, 내부 ALB
scripts/verify-web.sh
scripts/deploy.sh edge          # 7. VPC origin과 CloudFront 배포
scripts/deploy.sh callback      # 8. CloudFront 주소를 Cognito와 웹 서버에 반영
scripts/verify-edge.sh
CMA_UI_PLAYWRIGHT=<playwright-core 폴더> node scripts/verify-live.mjs
```

- `runner`는 AWS의 tool runner 번들을 `runner/.bundle/`에 내려받아 이미지를 만든다. 번들은 AWS Intellectual Property License로 제공되므로 커밋하지 않는다. V2 런타임이 `READY`가 될 때까지 몇 분 걸린다.
- `web`은 `web/`에 커밋하지 않은 변경이 있으면 거절한다. 이미지 태그가 `web/`을 마지막으로 바꾼 커밋의 해시이기 때문이다. 같은 태그가 저장소에 있으면 다시 만들지 않는다.
- `edge`는 6분쯤 걸린다(VPC origin 2분 35초, 스택 전체 6분으로 측정했다).
- `preflight.sh`는 내부 ALB에 가용 영역마다 private subnet 하나씩을 준다. Karpenter가 어느 영역에 노드를 만들어도 ALB가 그 Pod에 요청을 보낼 수 있어야 하기 때문이다.
- 배포 뒤에는 `scripts/preflight.sh --allow-existing`으로 점검한다. 옵션 없이 실행하면 `cma-desk` 이름의 자원이 이미 있다는 항목이 실패한다.

현재 상태는 `scripts/deploy.sh status`로 본다. 스택 셋의 이름과 리전, 상태를 출력한다.

## 사용자 추가

가입은 꺼져 있다. 사용자는 운영자가 만든다. 터미널에서 직접 실행하고 암호를 두 번 입력한다.

```bash
scripts/create-user.sh <사용자 이름>
```

사용자 이름에는 영문자, 숫자, `.`, `_`, `-`, `@`를 쓴다. 이메일 주소 형태의 이름도 받는다. 풀에 이메일 별칭이 없어서 이름은 입력한 문자열 그대로 저장되고 그 주소로 메일을 보내지 않는다.

암호는 8자 이상이고 대문자, 소문자, 숫자가 있어야 한다. 스크립트는 암호를 화면에 표시하지 않고 AWS CLI의 표준 입력으로만 전달한다. 터미널이 아닌 곳(파이프, Claude Code의 `!` 명령)에서는 실행을 거절한다. 이미 있는 사용자 이름을 주면 암호만 새로 설정한다.

사용자를 지울 때는 사용자 풀 ID를 스택 출력에서 읽어 쓴다.

```bash
. scripts/deploy.sh && load_env
aws cognito-idp admin-delete-user --region "$AWS_REGION" \
  --user-pool-id "$(stack_output "$CORE_STACK" UserPoolId)" --username <사용자 이름>
```

세션은 사용자의 `sub`에 연결된다. 지운 사용자의 세션은 CMA와 DynamoDB에 남고 같은 이름으로 다시 만든 사용자에게는 보이지 않는다. 사용자를 지우기 전에 그 사용자가 화면에서 자기 세션을 지우게 한다. 남은 세션은 `scripts/cleanup.sh sessions --yes`로 지우는데, 이 명령은 모든 사용자의 세션을 지운다.

사용자의 memory store도 `sub`에 연결되고 같은 방식으로 남는다. 사용자를 지우기 전에 그 사용자가 화면의 `/memory`에서 전체 삭제를 하게 한다. 남은 store는 `scripts/cleanup.sh memory --yes`로 지우는데, 이 명령은 모든 사용자의 store를 지운다.

## Skill 추가

1. `skills/<이름>/SKILL.md`를 만든다. 첫머리의 `name`과 `description`이 에이전트가 Skill을 고르는 기준이다. 스크립트는 같은 폴더에 둔다.
2. `bash skills/tests/test_scripts.sh`로 스크립트를 확인한다.
3. `scripts/deploy.sh skills`로 S3 `skills/`에 올린다. `--dry-run`을 붙이면 올리거나 지울 파일만 보여 준다. 저장소에 없는 파일은 S3에서도 지운다(`--delete`).

새 Skill은 그 뒤에 만든 세션부터 보인다. 화면의 Skills 목록은 S3의 폴더 목록을 읽으므로 따로 배포할 것은 없다. Skill이 쓰는 Python 패키지나 글꼴이 tool runner 이미지에 없으면 `runner/Dockerfile`에 추가하고 `scripts/deploy.sh runner`를 실행한다.

## 에이전트 정의 변경

시스템 프롬프트는 `agent/system-prompt.md`, 도구와 MCP 서버와 Skills 폴더는 `agent/definition.mjs`에 있다. 모델과 권한 모드의 표는 `web/modes.js`에 있고 웹 서버와 에이전트 정의가 함께 읽는다.

```bash
cd web && npm test && cd ..     # 정의의 테스트가 여기에 있다
scripts/deploy.sh agent         # 같은 에이전트를 갱신한다(ID는 그대로, version이 올라간다)
node scripts/smoke.mjs
```

- 갱신한 정의는 새로 만드는 세션에 적용된다. 열려 있던 세션에 적용되는지는 확인하지 않았다.
- 에이전트의 실행 역할은 만들 때만 정해진다. 역할을 바꾸려면 에이전트를 archive하고 새로 만들어야 한다. 그러면 ID가 바뀌므로 `kubectl -n cma-desk rollout restart deployment/cma-desk-web`으로 웹 서버를 다시 시작한다. 웹 서버는 시작할 때 SSM에서 ID를 읽는다.
- `web/modes.js`를 바꿨으면 웹 서버도 배포한다(`scripts/deploy.sh web`).
- 화면이 답하는 도구(`web/tools.js`의 `TodoWrite`, `AskUserQuestion`, `ExitPlanMode`)는 에이전트 정의와 웹 서버가 함께 쓴다. 도구를 더하거나 바꿨으면 `agent`를 먼저, `web`을 그다음에 이어서 배포한다. 도구를 쓰는 규칙은 에이전트의 시스템 프롬프트에 있고, 웹 서버는 세션을 만들 때마다 도구 목록을 함께 보낸다. 정의에 없는 custom 도구를 세션의 도구 목록만으로 쓸 수 있는지와 두 단계 사이에 만든 세션의 동작은 확인하지 않았다(`docs/verification/custom-tools.md`). 배포 뒤에 새 세션으로 확인한다.

### 웹 검색 규칙을 바꾸는 변경

시스템 프롬프트의 "웹 검색" 규칙은 검색 서비스가 돌려주는 결과에 맞춰 쓴 것이다(`docs/verification/web-search.md`). 규칙을 바꾸기 전과 뒤에 같은 질문으로 측정해 비교한다. 두 스크립트 모두 운영 중인 에이전트의 정의와 사용자의 세션을 건드리지 않는다.

```bash
scripts/spike/run.sh 26-web-search-language.mjs before head      # 커밋된 프롬프트로 질문 다섯 개를 실행한다
scripts/spike/run.sh 26-web-search-language.mjs after worktree   # 작업 폴더의 프롬프트로 같은 질문을 실행한다
scripts/spike/run.sh 26-web-search-language.mjs deployed live   # 배포한 뒤에 운영 중인 에이전트로 같은 질문을 실행한다
node scripts/spike/27-web-search-api.mjs today                   # 검색 API를 직접 호출해 결과의 언어를 센다
```

- 26번은 임시 에이전트와 세션을 만들고 끝나면 세션을 삭제하고 에이전트를 archive한다. 한 번에 3분쯤 걸리고 모델의 답은 실행마다 다르므로 두 번 이상 실행해 비교한다. `live`는 임시 에이전트를 만들지 않는다. 운영 중인 에이전트로 세션 다섯 개를 만들고 끝나면 삭제한다.
- 27번은 자원을 만들지 않는다. connector의 새 버전이나 검색 결과의 변화를 확인할 때 쓴다. 국가 입력(`userLocation.country`)이 결과를 바꾸기 시작하면 대상의 connector 버전을 `1.3.1` 이상으로 올리는 것을 다시 검토한다. 버전은 CloudFormation의 `ConnectorSource`로 지정할 수 없고 `UpdateGatewayTarget` 호출의 `source.version`으로만 바꿀 수 있다.
- 결과는 `docs/verification/raw/`에 저장되고 커밋하지 않는다.

### memory store를 쓰는 변경

세션 사이의 기억(2026-12-12)은 에이전트 정의와 웹 서버를 함께 바꾼다. 웹 서버 역할의 권한과 스택은 바꾸지 않으므로 `core`는 배포하지 않는다(`docs/verification/memory-store.md`의 "웹 서버 역할의 권한").

```bash
git commit ...                     # web/의 변경을 커밋해야 web 단계가 배포한다
scripts/deploy.sh agent            # 1. memory toolset과 시스템 프롬프트의 "기억" 부분
scripts/deploy.sh web              # 2. 웹 서버와 화면
scripts/verify-web.sh && scripts/verify-edge.sh
CMA_UI_PLAYWRIGHT=<playwright-core 폴더> node scripts/verify-live.mjs   # 한 세션이 저장한 것을 새 세션이 읽는지, 다른 사용자가 404를 받는지
```

웹 서버는 세션을 만들 때마다 memory toolset이 든 도구 목록을 보낸다. toolset이 에이전트 정의에 없고 세션의 도구 목록에만 있어도 세션이 만들어지는 것은 확인했다. `agent`를 먼저 배포하는 이유는 무엇을 저장할지 정하는 시스템 프롬프트 때문이다.

배포 전에 만든 세션은 store 없이 전과 같이 동작한다. 그런 세션에서 권한 모드를 바꾸면 toolset이 든 도구 목록이 전송되는데 이 갱신이 받아들여지는 것도 확인했다(`docs/verification/memory-store.md`의 25번).

### 세 단계에 걸친 변경

웹 서버 역할의 권한, 에이전트 정의, 웹 서버를 함께 바꾼 변경(2026-12-12의 첨부와 화면이 답하는 도구)은 이 순서로 배포한다.

```bash
git commit ...                     # web/의 변경을 커밋해야 web 단계가 배포한다
scripts/deploy.sh core --dry-run   # 변경 세트에 WebRole과 WebIdentity의 Modify만 있는지 본다
scripts/deploy.sh core             # 1. 웹 서버 역할이 outputs/<세션>/uploads/에 쓸 권한
scripts/deploy.sh agent            # 2. 도구와 시스템 프롬프트
scripts/deploy.sh web              # 3. 웹 서버와 화면
scripts/verify-web.sh && scripts/verify-edge.sh
CMA_UI_PLAYWRIGHT=<playwright-core 폴더> node scripts/verify-live.mjs   # 새 화면을 로그인한 사용자로 확인
```

변경 세트에는 `WebRole`과 `WebIdentity` 두 줄이 `Modify`로 나온다. `WebIdentity`는 역할의 ARN을 참조해서 함께 나오는 것이고 교체되지 않는다. 다른 자원이 나오거나 `(replacement)` 표시가 있으면 적용하지 않고 템플릿의 차이를 먼저 본다.

`core`가 먼저여야 새 웹 서버의 파일 올리기가 실패하지 않는다. 권한 없이 웹 서버만 배포하면 올리기 요청이 S3에서 거절되어 화면에 첨부 실패 안내가 나온다. 그림 첨부는 S3를 쓰지 않으므로 영향이 없다.

## 웹 서버 변경과 배포

```bash
cd web && npm test && CMA_UI_PLAYWRIGHT=<playwright-core 폴더> npm run test:browser && cd ..
git commit ...                  # web/의 변경을 커밋해야 배포된다
scripts/deploy.sh web
scripts/verify-web.sh && scripts/verify-edge.sh
```

Pod는 하나씩 교체된다. 새 Pod는 ALB가 대상을 정상으로 판정한 뒤에 준비 상태가 되고(readiness gate), 교체되는 Pod는 20초 동안 요청을 계속 처리한 뒤 종료한다(preStop). 교체 중에 열려 있던 스트림은 끊기고 화면이 다시 연결한다. 측정값은 `docs/verification/deploy.md`의 "Pod 교체와 요청"에 있다.

`web` 단계가 끝난 직후에는 종료 대기 중인 기존 Pod가 목록에 남아 있다. 그때 `scripts/verify-web.sh`를 실행해 마지막 항목(Pod에서 ALB로 보낸 요청)만 `could not run`으로 실패하면 기존 Pod가 없어진 뒤 다시 실행한다(`docs/verification/deploy.md`의 2026-12-13 기록).

열려 있는 앱은 새 service worker를 받아 "새 버전" 안내를 보여 준다.

## origin 확인 값 교체

CloudFront가 `X-Origin-Verify` 헤더로 보내고 ALB가 확인하는 값이다. Secrets Manager의 `cma-desk/origin-verify`에 있다. 값이 노출됐다고 볼 때 교체한다.

```bash
scripts/deploy.sh rotate-origin
```

이 명령은 네 단계를 순서대로 실행한다.

1. 새 임의 값을 비밀의 현재 값으로 저장한다. 값은 출력하지 않는다.
2. `web`: ALB가 새 값과 CloudFront가 지금 보내는 값을 모두 받는다. ALB 규칙이 두 값을 받을 때까지 최대 3분 기다리고 그렇게 되지 않으면 CloudFront를 바꾸지 않고 멈춘다.
3. `edge`: CloudFront가 새 값을 보낸다. 스택 갱신은 모든 엣지에 배포가 끝날 때까지 기다린다.
4. `web`: ALB가 새 값만 받는다.

두 값을 함께 받는 구간이 있어서 교체 중에도 요청이 거절되지 않는다. 어느 단계든 실패하면 명령이 그 자리에서 멈춘다. 스택이나 비밀을 조회하지 못한 경우에도 멈추고, 조회 실패를 "없음"으로 읽지 않는다.

실패했으면 같은 명령을 다시 실행한다. CloudFront가 아직 이전 값을 보내는 상태이면 새 값을 또 만들지 않고 남은 단계를 이어서 실행한다. edge 스택이 `UPDATE_FAILED`처럼 완료가 아닌 상태이면 CloudFront가 어느 값을 보내는지 알 수 없으므로, 그동안 `web`은 현재 값과 이전 값을 모두 받게 한다. 끝난 뒤 `scripts/verify-web.sh`와 `scripts/verify-edge.sh`로 확인한다.

쿠키 서명 키(`cma-desk/cookie-key`)는 웹 서버가 시작할 때 읽는다. 값을 바꾸고 웹 서버를 다시 시작하면 모든 사용자가 다시 로그인해야 한다.

## 릴리스

릴리스는 `main`의 한 커밋에 버전 번호를 붙이는 일이다. 배포와 따로 하고, 배포해서 확인한 상태에 붙인다. 버전은 Semantic Versioning을 따르고 세 곳에 같은 값을 쓴다: `web/package.json`의 `version`, `CHANGELOG.md`의 절 제목, git 태그 `v<버전>`.

1. `CHANGELOG.md`의 영어 부분과 한국어 부분에서 `[Unreleased]`의 내용을 `[<버전>] - <날짜>` 절로 옮기고 빈 `[Unreleased]`를 남긴다. 파일 끝의 링크 두 줄도 고친다.
2. `web/package.json`과 `web/package-lock.json`의 버전을 바꾼다.
3. `README.md` 첫머리의 버전 줄을 고친다.
4. 테스트와 식별자 점검을 실행하고 `Release <버전>`으로 커밋한 뒤 태그를 만든다.
5. 사용자가 말한 뒤에 `main`과 태그를 push하고 GitHub Release를 만든다. 릴리스 노트에도 환경 식별자를 쓰지 않는다.

```bash
(cd web && npm version 1.0.0 --no-git-tag-version)        # package.json과 package-lock.json
npm --prefix web test && bash tests/run-all.sh && scripts/check-identifiers.sh --all
git commit -m "Release 1.0.0"
git tag -a v1.0.0 -m "Release v1.0.0"
git push origin main v1.0.0
gh release create v1.0.0 --title "v1.0.0" --notes-file <릴리스 노트 파일>
```

버전을 올린 커밋은 `web/package.json`을 바꾸므로 다음 `scripts/deploy.sh web`의 이미지 태그는 그 커밋이 된다. 웹 서버는 이 버전 값을 읽지 않는다. 버전만 다른 이미지를 릴리스 때문에 다시 배포하지 않는다.

## 문제 해결

먼저 볼 것은 세 가지다.

```bash
scripts/deploy.sh status
scripts/verify-web.sh && scripts/verify-edge.sh
kubectl -n cma-desk logs deployment/cma-desk-web -c web --since=10m
```

웹 서버의 로그는 한 줄에 JSON 하나다. 요청마다 경로와 응답 코드가 있고 대화 내용은 없다. 클러스터의 자동 계측이 출력하는 줄이 섞여 있으므로 `{`로 시작하는 줄만 읽는다.

| 증상 | 볼 것 | 조치 |
| --- | --- | --- |
| 모든 요청이 403 | ALB 규칙의 헤더 값과 CloudFront가 보내는 값이 다르다. `scripts/verify-edge.sh`의 `/healthz` 항목이 실패한다. | `scripts/deploy.sh web`으로 규칙을 비밀의 현재 값에 맞춘다. 교체 중이었다면 `scripts/deploy.sh rotate-origin`을 다시 실행한다. |
| 로그인 뒤 오류 화면 | Cognito의 callback 주소와 웹 서버의 `PUBLIC_BASE_URL`이 CloudFront 주소와 다르다. | `scripts/deploy.sh callback` |
| 스트림이 끊긴다 | 화면이 스스로 다시 연결하고 빠진 이벤트를 목록으로 채운다. 반복되면 Pod가 교체되고 있는지(`kubectl -n cma-desk get events`) 본다. 서버는 10초마다 주석 줄을 보내고 CloudFront의 origin 응답 대기는 60초, ALB의 유휴 시간은 120초다. | Pod 교체(롤아웃, Karpenter의 노드 통합)면 조치할 것이 없다. `/healthz`가 실패하면 `scripts/verify-web.sh`의 실패 항목을 따른다. |
| 권한 확인 상자가 나오지 않고 멈춘다 | 세션이 답을 기다리는 상태(`requires_action`)다. | 화면을 새로 고친다. 지난 이벤트에서 기다리는 질문을 다시 보여 준다. 답할 수 없으면 Esc로 중단하고 다시 요청한다. |
| 권한 모드가 바뀌지 않는다 | 세션이 실행 중이면 CMA가 갱신을 거절한다. | 턴이 끝난 뒤에 바꾸거나 Esc로 중단한다. |
| 새 세션의 첫 도구 호출이 느리다 | 컨테이너가 시작하는 시간이다. 첫 도구 호출까지 11초, pandas와 matplotlib을 처음 읽는 `bash`가 31초였다. 같은 세션의 다음 `bash`는 0.7초다. | 정상이다. 15분 넘게 쉰 세션도 컨테이너가 새로 만들어져 같은 시간이 걸린다. |
| 쉬었던 세션에서 파일이 없다 | 유휴 900초 뒤에는 컨테이너가 새것이다. `/mnt/workspace`의 파일은 없어진다. | 남길 파일은 `/mnt/outputs`에 쓰게 한다. Files 영역에 보이는 파일은 S3에 있다. |
| 메시지를 보내면 `The sandbox could not be started` | 세션이 런타임을 시작하지 못했다. | 런타임 상태를 본다: `aws bedrock-agentcore-control get-agent-runtime --region ap-northeast-2 --agent-runtime-id <ID> --query status`. 환경 변수 필드는 조회하지 않는다. `READY`가 아니면 `scripts/deploy.sh runner`를 다시 실행한다. |
| 새 세션이 이전 세션의 내용을 기억하지 못한다 | `/memory`의 목록에 그 내용이 있는지 본다. 세션을 시작할 때 "memory 없이 시작했습니다" 안내가 나왔으면 store를 만들거나 읽지 못한 것이다. 웹 서버 로그에서 `memory_unavailable`, `memory_store_gone`, `memory_store_orphan`을 찾는다. | 목록에 없으면 에이전트가 저장하지 않은 것이다. 기억해 달라고 다시 말하거나 `/memory`에서 직접 추가한다. `memory_unavailable`이 반복되면 로그의 오류 코드로 CMA 호출 실패의 원인을 본다. `memory_store_gone`은 앱 밖에서 store가 삭제된 것이고 웹 서버가 새 store를 만든다. |
| 세션에서 memory 도구가 store가 삭제됐다고 답한다 | 그 세션이 열려 있는 동안 사용자가 `/memory`에서 전체 삭제를 했다. | 정상이다. 새 세션을 시작하면 새 store를 쓴다. |
| Seoul MCP 도구가 오류를 낸다 | 기존 런타임 `seoul_opendata_mcp`의 상태다. 이 프로젝트가 관리하지 않는다. | 그 런타임의 담당 세션에 알린다. 이 저장소에서는 변경하지 않는다. |
| Pod가 시작하지 못한다 | `kubectl -n cma-desk describe pod`. 웹 서버는 시작할 때 SSM 파라미터와 쿠키 키를 읽는다. | Pod Identity 연결(`cma-desk-core`)과 `/cma-desk/agent-id`가 있는지 확인한다. |

## 정리

지운 것은 되돌릴 수 없다. 데모의 소유자가 정한 때에만 `--yes`로 실행한다.

```bash
scripts/cleanup.sh all          # 지울 대상과 수만 출력한다. 아무것도 바꾸지 않는다.
scripts/cleanup.sh all --yes    # 실제로 지운다.
```

`all`은 세션, memory store, 에이전트, edge, web, core, 도쿄 스택 순서로 지운다. 단계 하나만 실행할 수도 있다(`sessions`, `memory`, `agent`, `edge`, `web`, `runner-images`, `core`, `web-search`). 스크립트는 이름이 `cma-desk`로 시작하거나 태그가 `Project=cma-desk`인 자원만 다루고 지우기 전에 그 조건을 확인한다. 앞 단계가 남아 있으면 뒤 단계를 거절한다.

- `memory`는 이름이 `cma-desk-memory`이고 `metadata`의 `app`이 `cma-desk`인 memory store와 DynamoDB의 store 기록을 지운다. 기록이 없는 store도 이 표시가 있으면 지우므로 한 계정의 한 리전에 이 앱의 배포가 하나라는 전제로 쓴다. 기록에 있는 store가 이 표시를 갖고 있지 않으면 지우지 않고 멈춘다. store 기록이 남아 있으면 `core`가 테이블 삭제를 거절한다.
- 에이전트는 지울 수 없어서 archive한다.
- `edge`는 CloudFront 배포와 VPC origin이 없어질 때까지 기다린다.
- `runner-images`는 런타임이 쓰지 않는 이미지만 지우고 `all`에 들어 있지 않다.
- 스크립트가 지우지 않는 것: AgentCore Runtime의 CloudWatch 로그 그룹(`/aws/bedrock-agentcore/runtimes/cma_desk_runner-<ID>-DEFAULT`, 이름이 `cma-desk`로 시작하지 않고 보존 기간이 없다)과 `infra/env.local.sh`. 필요하면 직접 지운다.
- 공유 자원(`icn-eks-01`, `seoul_opendata_mcp`, VPC)은 대상이 아니다.
