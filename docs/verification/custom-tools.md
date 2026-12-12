# 화면이 답하는 도구와 첨부의 확인 기록 (19, 20)

2026-12-12(UTC)에 서울 리전의 CMA와 배포된 런타임으로 확인한 기록이다. 할 일 목록, 질문, 계획 모드, 이미지와 파일 첨부를 화면에 추가하기 전에 CMA가 이 기능에 필요한 이벤트를 어떻게 주고받는지 확인했다. 스크립트는 `scripts/spike/19-custom-tools.mjs`와 `scripts/spike/20-attachments.mjs`이고 `scripts/spike/run.sh <스크립트>`로 실행한다.

원본 결과는 `docs/verification/raw/`에 있고 커밋하지 않는다. 실험이 만든 임시 에이전트는 archive했고 세션은 삭제했다. 20번이 세션 폴더에 올린 파일도 실험 끝에 지웠다. 이벤트 원본에서 식별자를 지운 사본이 `web/tests/fixtures/`의 `custom-todo.json`, `custom-question.json`, `plan-mode.json`, `write-edit.json`, `image-input.json`이고 화면 테스트가 이 파일을 쓴다.

## 항목별 결과

| 번호 | 확인한 것 | 결과 |
| --- | --- | --- |
| 19 | custom tool을 가진 에이전트 생성 | 내장 도구, MCP 서버 둘과 함께 `type: custom` 도구 세 개(`TodoWrite`, `AskUserQuestion`, `ExitPlanMode`)를 가진 에이전트가 만들어졌다. |
| 19 | custom tool 호출의 이벤트 | 모델이 도구를 호출하면 `agent.custom_tool_use` 이벤트가 오고 세션이 `stop_reason.type`이 `requires_action`인 유휴 상태가 됐다. `stop_reason.event_ids`의 값이 그 호출 이벤트의 ID와 같았다. |
| 19 | 결과를 보낸 뒤 | `user.custom_tool_result`를 보내자 세션이 다시 실행됐고 모델이 결과를 읽고 답한 뒤 `end_turn`으로 끝났다. 질문의 답으로 보낸 "성동구"를 모델이 답에 썼다. |
| 19 | 실행 중이 아닌 세션의 도구 갱신 | `bash`, `write`, `edit`를 `enabled: false`로 바꾸는 갱신이 받아들여졌다. 이 상태에서 "bash로 실행해 달라"는 요청에 bash 호출은 0건이었고 모델이 `ExitPlanMode`로 계획을 제시했다. |
| 19 | 결과를 기다리는 세션의 도구 갱신 | 세션이 `ExitPlanMode`의 결과를 기다리는 동안 세 도구를 다시 켜는 갱신이 받아들여졌다. 그 뒤에 승인 결과를 보내자 모델이 bash를 1번 호출해 명령을 실행했다. |
| 19 | 안내 블록을 붙인 메시지 | 글 블록 두 개(사용자의 글, `<system-reminder>` 안내)로 보낸 `user.message`가 이벤트 목록에 두 블록 그대로 있었다. |
| 19 | 같은 호출에 결과를 두 번 보냄 | 두 번째 `user.custom_tool_result`도 오류 없이 받아들여졌다. |
| 19 | `write`, `edit`, `read`의 입력 | `write`는 `file_path`와 `content`, `edit`는 `file_path`, `old_string`, `new_string`, `read`는 `file_path`를 받는다. |
| 20 | 이미지 블록 | base64 PNG를 `image` 블록으로 넣은 메시지를 모델이 읽고 그림의 색을 맞게 답했다. 이벤트 목록의 메시지에 이미지 블록과 글 블록이 그대로 있었다. |
| 20 | 실행 중인 세션의 폴더에 올린 파일 | 세션이 만들어진 뒤 S3 `outputs/<세션 ID>/uploads/`에 올린 CSV를 에이전트가 `/mnt/outputs/uploads/<이름>`에서 읽었고 내용이 올린 것과 같았다. 올리고 읽기까지 3.2초가 걸렸다. |

## 화면에 반영한 것

- 화면은 `agent.custom_tool_use`를 받으면 그 호출을 기다리는 호출로 표시하고, 세션이 `requires_action`으로 멈춘 뒤에 결과를 보낸다. 권한 확인의 답을 보내는 것과 같은 방식(`createAnswerGate`)이다.
- 계획을 승인하면 웹 서버가 도구 갱신을 먼저 보내고 승인 결과를 그 뒤에 보낸다. 결과를 기다리는 세션이 도구 갱신을 받는다는 위 결과에 근거한 순서다.
- 같은 세션을 두 탭에서 열면 두 탭이 `TodoWrite`에 각각 결과를 보낸다. CMA가 두 번째 결과를 오류 없이 받으므로 따로 막지 않았다.
- 계획 모드와 bash 모드는 메시지에 붙이는 `<system-reminder>` 블록으로 에이전트에게 알린다. 화면은 이 블록을 사용자의 글로 표시하지 않는다.

## 확인하지 않은 것

- 배포된 에이전트 `cma-desk`에는 아직 이 도구들이 없다. 위 결과는 실험용 임시 에이전트로 얻었다. `scripts/deploy.sh agent`(`agent/sync.mjs`)로 정의를 반영한 뒤 배포된 화면에서 다시 확인해야 한다.
- 세션의 도구 목록에 custom 도구를 넣은 요청은 그 도구가 정의에도 있는 에이전트에서만 보냈다. 정의에 없는 custom 도구를 세션의 목록만으로 쓸 수 있는지는 확인하지 않았다. 그래서 에이전트를 웹 서버보다 먼저 배포한다(`docs/runbook.md`의 "세 단계에 걸친 변경").
- 웹 서버 역할의 S3 쓰기 권한(`outputs/*/uploads/*`)은 템플릿에만 있고 스택에 반영하지 않았다. 20번은 개발 서버의 자격 증명으로 파일을 올렸다.
- 결과를 기다리는 세션에 새 `user.message`를 보냈을 때의 동작은 확인하지 않았다. 화면은 질문이나 계획 대화상자가 열려 있는 동안 프롬프트를 보여 주지 않는다.
- GIF와 WebP 이미지, 10 MiB에 가까운 파일은 보내 보지 않았다.
