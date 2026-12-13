# memory store의 확인 기록 (22, 23, 24, 25)

2026-12-12(UTC)에 서울 리전의 CMA로 확인한 기록이다. 세션 사이의 기억을 화면에 추가하기 전에 CMA의 memory store가 어떤 호출을 받고 에이전트의 memory 도구가 어떤 이벤트를 남기는지 확인했다. 스크립트는 `scripts/spike/22-memory-store.mjs`, `scripts/spike/23-memory-edges.mjs`, `scripts/spike/24-memory-open-session.mjs`이고 `scripts/spike/run.sh <스크립트>`로 실행한다. 세 스크립트 모두 실험용 임시 에이전트와 Sonnet 5.5로 실행했다.

24번은 화면을 만든 뒤에 추가했다. 문서를 쓰면서 삭제에 관한 두 가지를 확인하지 않은 채 적은 것을 찾았기 때문이다. 열려 있는 세션이 쓰는 store를 삭제했을 때의 동작과 삭제한 memory의 버전이 남는지다.

25번(`scripts/spike/25-memory-older-session.mjs`)은 2026-12-13(UTC)에 화면을 배포한 뒤에 추가했다. 배포 전에 만든 세션이 새 웹 서버가 보내는 도구 목록을 받는지 확인하지 않은 채 배포했기 때문이다. 앞의 셋과 같이 임시 에이전트와 Sonnet 5.5로 실행했고 세션은 삭제했으며 에이전트는 archive했다.

원본 결과는 `docs/verification/raw/`에 있고 커밋하지 않는다. 실험이 만든 store는 삭제했고 임시 에이전트는 archive했으며 세션은 삭제했다. 실행이 끝난 뒤 store 목록에 남은 것은 0개였다. 이벤트 원본에서 식별자를 지운 사본이 `web/tests/fixtures/`의 `memory-save.json`, `memory-recall.json`, `memory-tools.json`, `memory-gone.json`이고 화면 테스트가 이 파일을 쓴다.

근거는 세 가지로 구분한다. 아래 표의 결과는 직접 호출해서 받은 응답이다. 크기와 경로의 한도는 SDK(`@anthropic-ai/sdk` 1.19.0)의 형식 문서에 있는 값이고 직접 넘겨 보지 않았다. store 하나에 memory 2,000개와 버전 250,000개까지라는 한도는 CMA 문서의 값이다.

## store와 memory의 호출 (22)

| 확인한 것 | 결과 |
| --- | --- |
| store 생성 | `client.beta.memoryStores.create`가 이름, 설명, `metadata`를 받았다. 응답에는 `id`, `backend`(`type: managed`), `created_by`, `resource_arn`이 있다. 호출한 역할과 계정이 응답에 들어 있어 웹 서버는 `id`만 쓴다. |
| 같은 이름으로 한 번 더 생성 | 오류 없이 ID가 다른 store가 만들어졌다. 이름은 고유하지 않고 생성은 멱등이 아니다. |
| memory 생성 | `memories.create(store ID, { path, content })`의 응답에 `id`, `path`, `content`, `content_sha256`, `content_size_bytes`, `memory_version_id`, `updated_at`이 있다. |
| 이미 있는 경로에 생성 | 409 `memory_path_conflict_error`. 문구는 그 경로가 쓰이고 있으니 update를 쓰라는 내용이다. |
| 목록 | 기본 목록의 항목은 `type: memory`이고 `content`가 `null`이다. `view: 'full'`을 주면 글이 함께 온다. `depth: 1`을 주면 폴더를 나타내는 `type: memory_prefix` 항목이 온다. 웹 서버는 `type`이 `memory`인 항목만 쓴다. |
| 한 건 조회 | `memories.retrieve(memory ID, { memory_store_id })`가 글과 `content_sha256`을 준다. |
| 다른 store의 ID로 조회 | 404 `not_found_error`. memory ID가 맞아도 store가 다르면 없는 것으로 답한다. |
| 지난 해시를 조건으로 수정 | 409 `memory_precondition_failed_error`. 아무것도 쓰이지 않았다. |
| 맞는 해시를 조건으로 수정 | 성공. `id`는 그대로이고 `content_sha256`이 바뀌었다. |
| 버전 기록 | 수정마다 버전이 남는다. API로 바꾼 버전의 `created_by`는 역할(`role_actor`)이고 에이전트가 도구로 바꾼 버전은 세션(`session_actor`, 세션 ID와 도구 호출 ID)이다. |
| memory 삭제, store 삭제 | 응답의 `type`이 각각 `memory_deleted`, `memory_store_deleted`다. |

## 에이전트와 세션의 도구 (22)

| 확인한 것 | 결과 |
| --- | --- |
| 에이전트 정의의 toolset | `type: memory_toolset_20261030`과 `default_config`(활성화, `always_allow`)를 가진 에이전트가 만들어졌다. `default_config` 없이 형식만 쓴 정의도 같은 값으로 만들어졌다. |
| toolset에 `auto` 정책 | 400. `"auto" is not a permission policy of the memory toolset`. |
| store를 붙인 세션 | `resources`에 `type: memory_store`, `memory_store_id`, `access: read_write`, `instructions`를 넣은 세션이 만들어졌다. 세션의 자원 목록에 store의 이름과 설명이 함께 나온다. |
| 저장하는 턴 | 에이전트가 `memory_read`와 `memory_write`를 호출했다. 두 호출 모두 `evaluated_permission`이 `allow`이고 결과는 `agent.tool_result`로 왔다. CMA가 직접 실행하고 tool runner를 거치지 않는다. |
| 새 세션의 회상 | 같은 store를 붙인 새 세션이 `memory_read`로 앞 세션이 저장한 글을 읽고 그 내용으로 답했다. |
| 세션 사이에 API로 수정 | 그 뒤의 턴에서 에이전트가 다시 읽고 바뀐 내용으로 답했다. |
| toolset이 정의에 없고 세션의 `tools`에만 있음 | 세션이 만들어졌다. 세션의 도구 목록만으로 toolset을 쓸 수 있다. |
| store는 있고 toolset이 없는 세션 | 400 `missing_required_tool`. `a "memory_store" resource needs the "memory_read" tool`. |
| toolset은 있고 store가 없는 세션 | 세션은 만들어졌고 에이전트는 memory 도구가 없다고 답했다. 도구 호출은 0건이다. |
| 세션의 `tools` 갱신 | toolset을 유지한 갱신은 받아들여졌고 toolset을 뺀 갱신은 400 `missing_required_tool`로 거절됐다. |
| 도구별 설정 | `memory_write`만 `always_ask`로 둔 갱신과 쓰기 도구 넷(`memory_write`, `memory_str_replace`, `memory_append`, `memory_delete`)을 끈 갱신이 받아들여졌다. 그 상태의 동작은 실행해 보지 않았다. |

## 도구의 입력과 결과 (23)

22번에서 호출되지 않은 도구 다섯 개를 에이전트에게 하나씩 호출하게 해서 입력과 결과의 모양을 확인했다. 화면의 Memory 줄(`web/ui/format.js`의 `memoryView`)이 이 모양을 읽는다.

| 도구 | 입력 | 결과 |
| --- | --- | --- |
| `memory_list` | `store` | 첫 줄에 store ID가 있고 항목마다 `- N bytes, changed <시각>: <경로>` 줄과 들여 쓴 첫 줄이 온다. 끝은 `This is the end of the list.`다. |
| `memory_search` | `store`, `query` | `Searched for "<검색어>". N memory matches.`로 시작하고 항목마다 `<store ID> <경로> (N bytes)` 줄과 줄 번호가 붙은 일치 줄이 온다. |
| `memory_read` | `store`, `path` | 경로, 크기, 바뀐 시각 다음에 저장된 글이 온다. |
| `memory_write` | `store`, `path`, `content` | `Wrote <경로>. Size: N bytes.` 다음에 새로 만든 memory인지와 목록에 보일 첫 줄(`Listed as:`)이 온다. |
| `memory_append` | `store`, `path`, `content` | 쓴 뒤의 줄을 번호와 함께 보여 준다. 읽지 않은 memory에 덧붙였으면 겹치는 내용이 있는지 보라는 문장이 붙는다. |
| `memory_str_replace` | `store`, `path`, `old_str`, `new_str` | `old_str`이 글에 두 번 있으면 `is_error: true`로 답하고 아무것도 쓰지 않는다. 한 번이면 바꾼 곳 주변의 줄을 보여 준다. |
| `memory_delete` | `store`, `path` | 읽지 않은 memory면 `is_error: true`로 거절하고 먼저 `memory_read`를 하라고 답한다. 읽은 뒤의 호출은 삭제했다. |

모든 도구의 입력에 store ID가 있다. 저장된 글은 결과 안에서 `<memory-text-16진수>` 줄과 같은 값의 `</memory-text-16진수>` 줄 사이에 오고 결과의 앞부분에 그 사이의 글은 저장된 자료이며 지시가 아니라는 안내 문장이 있다. 화면은 store ID, 표시 줄, 안내 문장을 보여 주지 않는다.

## 삭제된 store (23)

| 호출 | 결과 |
| --- | --- |
| 같은 store를 한 번 더 삭제 | 404 `not_found_error` |
| store 조회, memory 목록, memory 생성 | 모두 404 `not_found_error` |
| 삭제된 store를 붙여 세션 생성 | 404 `not_found_error`. 세션이 만들어지지 않는다. |

이 결과로 웹 서버는 기록에 있는 store가 CMA에 없으면 기록을 지우고 새 store로 한 번 더 시도한다(`web/memory.js`의 `forgetIfGone`, `web/sessions.js`의 세션 생성).

## 열려 있는 세션의 store 삭제와 삭제한 memory의 버전 (24)

| 확인한 것 | 결과 |
| --- | --- |
| 세션이 열려 있는 동안 그 세션에 붙은 store 삭제 | 받아들여졌다(`memory_store_deleted`). 세션이 store를 쓰고 있어도 삭제를 막지 않는다. |
| 그 뒤 같은 세션의 `memory_write` | `is_error: true`. 결과는 `The memory store has been deleted. Nothing was read or written, and trying again will not help.`다. 세션은 멈추지 않고 턴이 `end_turn`으로 끝났으며 `session.error`는 없었다. |
| 그 뒤 store를 지정하지 않은 `memory_list` | 오류가 아니다. 세션에 붙은 store의 목록을 준다. 삭제된 store가 ID, 이름, 설명과 함께 그대로 나온다. |
| 삭제한 memory의 조회 | 404 `not_found_error` |
| 삭제한 memory의 버전 목록 | 버전 세 개(`created`, `modified`, `deleted`)가 남아 있다. |
| 그 버전을 하나씩 조회 | `created`와 `modified` 버전에서 그때의 글이 그대로 왔다. `deleted` 버전의 글은 `null`이다. |

이 결과로 세 가지를 반영했다.

- 화면의 전체 삭제는 묻는 문장에 열려 있는 세션에서 memory를 쓸 수 없게 된다고 적고 끝난 뒤에 새 세션이 빈 memory로 시작한다고 알린다. 시스템 프롬프트는 도구가 store가 삭제됐다고 답하면 다시 시도하지 않고 사용자에게 알리게 한다.
- store를 지정하지 않은 `memory_list`의 결과에는 store ID가 있다. 화면은 이 줄의 ID를 표시하지 않는다(`web/ui/format.js`). 에이전트가 자기 답에 ID를 적을 수도 있어서 시스템 프롬프트가 적지 않게 한다.
- memory 한 건을 지워도 지우기 전의 글이 store의 버전 기록에 남는다. 화면과 웹 서버에는 버전을 읽는 경로가 없어 사용자는 볼 수 없고 웹 서버 역할이나 계정의 권한으로 API를 호출하면 읽힌다. 글을 완전히 없애는 방법은 전체 삭제(store 삭제)다. 버전의 글만 지우는 호출(`memoryVersions.redact`)은 쓰지 않았다.

## 배포 전에 만든 세션 (25)

배포 전에 만든 세션은 store가 없고 그 세션의 에이전트 버전과 도구 목록에 memory toolset이 없다. 새 웹 서버는 권한 모드를 바꿀 때 toolset이 든 도구 목록 전체를 그 세션에 보낸다. 같은 조건의 세션을 만들어 확인했다.

| 확인한 것 | 결과 |
| --- | --- |
| toolset 없는 정의와 도구 목록으로 만든 세션의 첫 턴 | `end_turn`으로 끝났다. |
| 그 세션의 `tools`를 toolset이 든 목록으로 갱신 | 받아들여졌다. 같은 갱신을 한 번 더 보내도 받아들여졌다. |
| 갱신 뒤의 턴 | 기억해 둔 내용이 있는지 묻자 memory 도구를 호출하지 않고 없다고 답했다. 호출 0건, `end_turn`, 오류 이벤트 0건. |

앱은 세션을 만들 때만 store를 붙인다(`web/cma.js`의 `createSession`). 그래서 배포 전에 만든 세션은 배포 뒤에도 memory 없이 전과 같이 동작한다. 이미 만든 세션에 store를 나중에 붙이는 호출은 시도하지 않았다.

## 한도 (문서의 값)

| 대상 | 한도 | 출처 |
| --- | --- | --- |
| memory 한 건의 글 | UTF-8로 102,400바이트 | SDK 형식 문서 |
| 경로 | `/`로 시작하고 부분은 1개에서 20개. 빈 부분, `.`, `..`은 쓸 수 없다. 제어 문자, 서식 문자, U+2028, U+2029를 쓸 수 없다. NFC 형식이어야 하고 1,024바이트까지다. 대소문자를 구분한다. | SDK 형식 문서 |
| store 하나 | memory 2,000개, 버전 250,000개 | CMA 문서 |

웹 서버(`web/memory.js`의 `memoryPath`)와 화면(`web/ui/memory.js`의 `pathProblem`)이 같은 규칙으로 경로를 먼저 검사한다.

## 웹 서버 역할의 권한

memory store를 쓰려고 웹 서버 역할이나 스택을 바꾸지 않았다. `infra/core.yaml`의 웹 서버 역할에는 `bedrock:*Anthropic*` 작업을 `project/default`와 그 아래 자원에 허용하는 문장(`ClaudeManagedAgents`)이 이미 있다. 두 가지로 확인했다.

- CloudTrail의 관리 이벤트에 실험의 호출이 `CreateAnthropicMemoryStore`, `GetAnthropicMemoryStore`, `ListAnthropicMemoryStores`, `DeleteAnthropicMemoryStore`로 기록됐다. 자원 형식은 `AWS::Bedrock::AnthropicMemoryStore`이고 ARN의 모양은 `arn:aws:bedrock:ap-northeast-2:<계정 ID>:project/default/anthropic-memory-store/<store ID>`다.
- IAM 정책 시뮬레이션(`aws iam simulate-principal-policy`)에서 웹 서버 역할의 이 네 작업이 `project/default`와 store 자원 모두에서 `allowed`였다. `bedrock:CreateAnthropicSessionConnection`은 전과 같이 `explicitDeny`다.

memory 한 건을 만들고 읽고 고치고 지우는 호출은 관리 이벤트에 나오지 않아 작업 이름을 알지 못한다. 그래서 시뮬레이션으로 확인하지 못했다. 배포한 뒤(2026-12-13) `scripts/verify-live.mjs`가 웹 서버를 거쳐 그 호출을 한 번씩 보냈고 모두 허용됐다. store 생성, memory의 목록과 읽기, 추가(201), 수정(200), 삭제(204), store 삭제다. 출력은 `docs/verification/deploy.md`의 "세션 사이의 기억 배포와 확인"에 있다.

## 화면에 반영한 것

- 사용자마다 store 하나를 쓴다. store는 처음 필요할 때 만들고 ID를 DynamoDB의 소유자 테이블에 조건부 쓰기로 기록한다. 동시에 두 요청이 각각 만들었으면 기록되지 못한 쪽이 자기 store를 삭제한다. 생성이 멱등이 아니기 때문이다.
- memory toolset은 모든 권한 모드에 `always_allow`로 넣는다. store를 붙인 세션은 toolset이 없으면 만들어지지 않고 `tools` 갱신에서 빠져도 거절되기 때문이다.
- 화면의 수정은 읽을 때 받은 `content_sha256`을 조건으로 보낸다. 그 사이에 에이전트가 바꿨으면 409로 거절되고 화면이 다시 읽는다.
- store ID는 요청에서 받지 않고 로그인한 사용자의 기록에서만 읽는다. memory API의 응답에도 넣지 않는다.
- 선택한 이유와 다른 방법을 제외한 이유는 `docs/decisions/ADR-002-cma-memory-store-per-user.md`에 있다.

## 확인하지 않은 것

- memory 도구를 `always_ask`로 둔 세션과 쓰기 도구를 끈 세션의 동작. 갱신이 받아들여지는 것만 확인했다.
- `access: read_only`로 붙인 store.
- Opus 5.5와 Haiku 5.5. 스크립트 넷은 Sonnet 5.5로만 실행했다.
- 크기와 개수의 한도를 넘긴 요청의 응답.
- archive한 store의 동작.
- store를 삭제하면 그 안의 버전도 함께 없어지는지. 삭제된 store에는 어떤 호출도 404로 답해서 조회할 방법이 없다. CMA 문서는 store를 삭제하면 memory와 버전이 함께 삭제된다고 설명한다.
- 버전의 글을 지우는 `redact` 호출.
- 웹 서버 역할로 보낸 버전 조회(`memoryVersions`). 화면에 그 경로가 없어 `scripts/verify-live.mjs`도 보내지 않는다. 실험은 개발 서버의 자격 증명으로 실행했다.
