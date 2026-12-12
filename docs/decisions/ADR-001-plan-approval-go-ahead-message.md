# ADR-001: Send the go-ahead for an approved plan as a user message

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

## Status
Accepted (2026-12-12)

## Context
In plan mode the session's `bash`, `write` and `edit` tools are off, and the agent presents its plan with the custom tool `ExitPlanMode`. The page shows the plan, and the user approves it and picks the mode to carry it out in. The server then turns the tools back on for that mode and sends the approval as the result of the tool call (`user.custom_tool_result`).

The first check on the deployed app (2026-12-12) found that an approved plan was not carried out in auto mode. The permission policy `auto` of CMA judges each `bash`, `write` and `edit` call, and it refused the first one after the approval with `reason_code: "high_risk"`. The agent then reported that the command was refused. The numbers, all with Sonnet 5.5:

- Approval sent as a tool result only, plan-mode notice in the conversation: refused in 3 of 3 runs of the check script and in 5 of 5 and 4 of 4 runs through the page.
- The same request without the plan-mode notice in the conversation: allowed.
- A reworded notice: refused in 5 of 5 runs. A notice that only asks for a plan first: refused in 1 of 3 runs.

Two limits of CMA narrow the choice. While a session waits for the result of a custom tool call, a request that carries a `user.message` is refused (400: only `user.tool_confirmation`, `user.custom_tool_result` or `user.interrupt` may be sent). A `system.message` is refused for Sonnet 5.5 (400: not supported on the model).

The script is `scripts/spike/21-plan-approval.mjs`, and the record is in `docs/verification/custom-tools.md`.

## Options Considered

### Option 1: Reword the plan-mode notice or the approval result
- **Pros**: No extra event and no extra model request.
- **Cons**: Measured, and the policy still refused the call (5 of 5 with a reworded notice, 1 of 3 with a softer one). The outcome would depend on wording that the policy reads, which a model update can change.

### Option 2: Carry out an approved plan with `always_allow`
- **Pros**: No call is refused.
- **Cons**: The session would not be in the mode the user picked. Choosing auto mode asks for the policy's check of each call, and this option removes it.

### Option 3: Send the approval result and a message in one request
- **Pros**: One request, and the user's word arrives as a message.
- **Cons**: CMA refuses it. A `user.message` is not accepted while the session waits for the result, and a `system.message` is not supported on Sonnet 5.5.

### Option 4: Send the result, then a go-ahead `user.message` in a second request
- **Pros**: Measured: the first writing call was allowed in 15 of 15 runs of the check script (3 with the message sent after the agent's turn ended, 3 with it sent at once, 9 with the exact events of the web server) and in the run through the page. The mode stays the one the user picked, and the policy still judges every call.
- **Cons**: One more model request for each approval, one short line of the agent in the transcript before the work starts, and a `user.message` in the event list that the user did not type.

## Decision
Option 4. The approval result tells the agent that the plan is approved, that plan mode is off, and to end its turn with one short line without calling a tool. Right after that request the server sends a `user.message` with a fixed go-ahead text (`PLAN_GO_AHEAD` in `web/tools.js`). CMA accepted that message 56 to 144 ms after the result, while the session was running, and queued it behind the agent's short reply. The session went idle once, at the end of the work.

The go-ahead is what the user did in the page, put in the form the policy takes as the user's word. The server sends it only for an approval (`answer.approve === true`) that the owner of the session sent, and its text is fixed in the server and not taken from the request.

The other options lost on measurement (1 and 3) or because they change what the user chose (2).

## Consequences

### Positive
- An approved plan is carried out in auto mode. `scripts/verify-live.mjs` checks this on the deployed app: no writing call before the approval, at least one after it, none refused, and the file the plan names among the files of the session.
- The session stays in the mode the user picked, with the policy's check of each call.

### Negative
- Every reader of the event list has to leave the go-ahead out of what the user typed. The page does (`userParts` and `typedLines` in `web/ui/format.js`): it makes no row and is not in the history of the prompt. Sample mode puts it in the history of the session without starting a turn.
- The transcript shows one short line of the agent ("the plan is approved") before the work starts, and each approval costs one more model request.
- If the go-ahead cannot be sent after the result went out, the agent has ended its turn and waits. The server answers 502 and records that the next message of the user must say that plan mode is off (`planTold`), so the user's next message starts the work.
- The fix rests on two behaviours of CMA that are measured and not documented: the policy takes a `user.message` as the user's word, and a message sent while the session runs is queued. If either changes, the plan check of `scripts/verify-live.mjs` fails.
- Approving a plan into ask or bypass mode goes the same way (result, then go-ahead). The `auto` policy does not judge calls in those modes, and they were not measured on the deployed app.

## References
- `docs/verification/custom-tools.md`: the measurements (21)
- `scripts/spike/21-plan-approval.mjs`: the check script and its variants
- `web/tools.js` (`PLAN_GO_AHEAD`, `planGoAhead`, `customResult`), `web/sessions.js` (`POST /api/sessions/:id/custom`)
- `docs/api-reference.md`: "Answer Custom Tool"

---

<a id="korean"></a>

# 한국어

## 상태
승인됨 (2026-12-12)

## 배경
계획 모드에서는 세션의 `bash`, `write`, `edit` 도구가 꺼져 있고 에이전트는 custom tool `ExitPlanMode`로 계획을 제시합니다. 화면이 계획을 보여 주면 사용자가 승인하면서 진행할 모드를 고릅니다. 서버는 그 모드에 맞게 도구를 다시 켜고 승인을 도구 호출의 결과(`user.custom_tool_result`)로 보냅니다.

배포된 앱을 처음 확인했을 때(2026-12-12) auto mode에서 승인한 계획이 실행되지 않았습니다. CMA의 권한 정책 `auto`는 `bash`, `write`, `edit` 호출을 하나씩 판단하는데, 승인 뒤의 첫 호출을 `reason_code: "high_risk"`로 거절했습니다. 에이전트는 명령이 거절됐다고 답했습니다. 수치는 모두 Sonnet 5.5로 얻었습니다.

- 승인을 도구 결과로만 보내고 대화에 계획 모드 안내가 있을 때: 확인 스크립트 3회 중 3회, 화면을 거친 5회 중 5회와 4회 중 4회 거절.
- 같은 요청에 계획 모드 안내가 없을 때: 허용.
- 안내의 문구를 바꿨을 때: 5회 중 5회 거절. 계획을 먼저 달라고만 쓴 안내: 3회 중 1회 거절.

CMA의 제약 두 가지가 선택을 좁혔습니다. 세션이 custom tool 호출의 결과를 기다리는 동안 `user.message`가 든 요청은 거절됩니다(400: `user.tool_confirmation`, `user.custom_tool_result`, `user.interrupt`만 보낼 수 있음). `system.message`는 Sonnet 5.5에서 거절됩니다(400: 모델이 지원하지 않음).

스크립트는 `scripts/spike/21-plan-approval.mjs`이고 기록은 `docs/verification/custom-tools.md`에 있습니다.

## 검토한 옵션

### 옵션 1: 계획 모드 안내나 승인 결과의 문구 변경
- **장점**: 이벤트와 모델 요청이 늘지 않습니다.
- **단점**: 테스트했고 정책은 여전히 호출을 거절했습니다(문구를 바꾼 안내로 5회 중 5회, 약한 안내로 3회 중 1회). 결과가 정책이 읽는 문구에 달려 있어 모델이 바뀌면 달라질 수 있습니다.

### 옵션 2: 승인한 계획을 `always_allow`로 실행
- **장점**: 거절되는 호출이 없습니다.
- **단점**: 세션이 사용자가 고른 모드가 아니게 됩니다. auto mode를 고른 것은 정책이 호출마다 판단하기를 바란 것인데 이 옵션은 그 판단을 없앱니다.

### 옵션 3: 승인 결과와 메시지를 한 요청으로 전송
- **장점**: 요청이 하나이고 사용자의 말이 메시지로 전달됩니다.
- **단점**: CMA가 거절합니다. 세션이 결과를 기다리는 동안 `user.message`를 받지 않고 `system.message`는 Sonnet 5.5가 지원하지 않습니다.

### 옵션 4: 결과를 보낸 뒤 두 번째 요청으로 진행 지시 `user.message` 전송
- **장점**: 테스트한 결과 확인 스크립트 15회 중 15회와 화면을 거친 실행에서 첫 쓰기 호출이 허용됐습니다. 15회는 에이전트의 턴이 끝난 뒤에 메시지를 보낸 3회, 바로 보낸 3회, 웹 서버가 보내는 이벤트 그대로 보낸 9회입니다. 모드는 사용자가 고른 그대로이고 정책은 모든 호출을 계속 판단합니다.
- **단점**: 승인마다 모델 요청이 한 번 늘고, 작업 전에 에이전트의 짧은 한 줄이 대화에 남고, 이벤트 목록에 사용자가 입력하지 않은 `user.message`가 생깁니다.

## 결정
옵션 4를 선택했습니다. 승인 결과는 계획이 승인됐고 계획 모드가 꺼졌다는 것, 도구를 호출하지 말고 짧은 한 줄로 턴을 끝내라는 것을 에이전트에게 알립니다. 서버는 그 요청 바로 뒤에 고정된 진행 지시 문구(`web/tools.js`의 `PLAN_GO_AHEAD`)를 `user.message`로 보냅니다. CMA는 세션이 실행 중일 때 이 메시지를 결과의 56~144ms 뒤에 받았고 에이전트의 짧은 답 뒤로 미뤘습니다. 세션은 작업이 끝날 때 한 번만 유휴 상태가 됐습니다.

진행 지시는 사용자가 화면에서 한 승인을 정책이 사용자의 말로 받아들이는 형식으로 옮긴 것입니다. 서버는 세션의 소유자가 보낸 승인(`answer.approve === true`)에만 이 메시지를 보내고, 문구는 요청에서 받지 않고 서버에 고정돼 있습니다.

옵션 1과 3은 테스트 결과로, 옵션 2는 사용자의 선택을 바꾸기 때문에 제외했습니다.

## 영향

### 긍정적
- auto mode에서 승인한 계획이 실행됩니다. `scripts/verify-live.mjs`가 배포된 앱에서 확인합니다. 승인 전 쓰기 호출 0건, 승인 뒤 1건 이상, 거절 0건, 계획에 적힌 파일이 세션의 파일 목록에 있는지를 봅니다.
- 세션은 사용자가 고른 모드로 유지되고 정책이 호출마다 판단합니다.

### 부정적
- 이벤트 목록을 읽는 코드는 모두 진행 지시를 사용자의 입력에서 빼야 합니다. 화면은 뺍니다(`web/ui/format.js`의 `userParts`, `typedLines`). 대화에 줄을 만들지 않고 프롬프트의 입력 기록에도 넣지 않습니다. 샘플 모드는 턴을 시작하지 않고 세션의 이벤트 기록에만 추가합니다.
- 작업 전에 에이전트의 짧은 한 줄("계획이 승인되었습니다")이 대화에 표시되고 승인마다 모델 요청이 한 번 늘어납니다.
- 결과를 보낸 뒤 진행 지시를 보내지 못하면 에이전트는 턴을 끝내고 기다립니다. 서버는 502로 답하고 사용자의 다음 메시지에 계획 모드가 꺼졌다는 안내를 붙이도록 기록합니다(`planTold`). 그래서 사용자의 다음 메시지가 작업을 시작합니다.
- 이 수정은 문서에 없고 테스트로만 확인한 CMA의 동작 두 가지에 의존합니다. 정책이 `user.message`를 사용자의 말로 받아들이는 것과 세션이 실행 중일 때 받은 메시지를 뒤로 미루는 것입니다. 둘 중 하나가 바뀌면 `scripts/verify-live.mjs`의 계획 확인이 실패합니다.
- ask나 bypass 모드로 승인해도 같은 순서(결과, 진행 지시)로 보냅니다. 이 두 모드에서는 `auto` 정책이 호출을 판단하지 않고, 배포된 앱에서 테스트하지 않았습니다.

## 참고 자료
- `docs/verification/custom-tools.md`: 테스트 결과(21)
- `scripts/spike/21-plan-approval.mjs`: 확인 스크립트와 변형
- `web/tools.js`(`PLAN_GO_AHEAD`, `planGoAhead`, `customResult`), `web/sessions.js`(`POST /api/sessions/:id/custom`)
- `docs/api-reference.md`: "Answer Custom Tool"
