# UI / UI 구현 상세

<a href="#english"><img src="https://img.shields.io/badge/lang-English-blue.svg" alt="English"></a>
<a href="#korean"><img src="https://img.shields.io/badge/lang-한국어-red.svg" alt="Korean"></a>

---

<a id="english"></a>

# English

### 1. Overview
The screen is drawn as a terminal. The middle column is a conversation in a fixed-width font with a prompt and a progress line, the left column lists the sessions, and the panel on the right shows the files, the Skills and the MCP servers of a session. All styles are written by hand in `web/ui/styles.css`, with a dark and a light theme and no CSS framework.

### 2. Components
| Component | Path | Purpose |
|---|---|---|
| Style sheet | `web/ui/styles.css` | Fonts, the colour variables of the dark and the light theme, the frame, the terminal column and the layouts for narrower screens. |
| Transcript | `web/ui/Transcript.jsx` | The conversation, drawn the way a terminal coding agent prints it. |
| Prompt | `web/ui/Prompt.jsx` | The prompt box: a text area that grows with its text, with the menu of commands and Skills, the files of the session after `@`, the mark of bash mode and the attachments above the box. |
| Permission dialog | `web/ui/PermissionDialog.jsx` | The question before a tool call that needs the user's yes: what would run, then the choices. |
| Picker | `web/ui/Picker.jsx` | A list to pick one item from with the keyboard, drawn the way a terminal draws it. |
| Sidebar | `web/ui/Sidebar.jsx` | The sessions on the left, by day, and under them the screen settings and the signed-in user. |
| Side panel | `web/ui/SidePanel.jsx` | The panel on the right: the files the agent saved, the Skills it can use and the MCP servers. |
| Progress line | `web/ui/StatusLine.jsx` | The line above the prompt while the agent works, with the task list under it. |
| Question dialog | `web/ui/QuestionDialog.jsx` | The questions of `AskUserQuestion`, one at a time: one choice or several, a typed answer, and a way to skip. |
| Plan dialog | `web/ui/PlanDialog.jsx` | The plan of `ExitPlanMode` with the modes to carry it out in, and a line for what should change. |
| Memory dialog | `web/ui/MemoryDialog.jsx` | The `/memory` dialog in the place of the prompt: the list of memories, the editor of one memory, a new memory, and the questions before a delete. |
| Lists | `web/ui/Lists.jsx` | The task list (`[x]`, `[ ]`) and the lines of an edit (`-`, `+`), shared by the conversation and the dialogs. |
| Text line | `web/ui/TextLine.jsx` | One line of typed text inside a dialog: a reason, an answer, what to change in a plan. |
| Markdown | `web/ui/Markdown.jsx` | The agent's text through react-markdown and remark-gfm. Raw HTML never becomes an element, and links are limited to http and https. |
| Tool text | `web/ui/format.js` | How tool calls and their results are written on the screen, always as text. `memoryView` turns the result of a memory tool into what the row shows. |
| Fonts | `web/ui/fonts/` | The fixed-width `CMA Desk Mono` (subsets of D2Coding), NanumSquare for the frame, and the two licence texts. |
| Icons | `web/ui/icons/` | The drawing `icon.svg` and the PNG icons made from it. |
| Font build | `scripts/build-fonts.py` | Makes the D2Coding subsets and gives them the family name `CMA Desk Mono`. |
| Icon build | `scripts/make-icons.mjs` | Draws the PNG icons from `web/ui/icons/icon.svg` with a headless browser. |
| Screen capture | `scripts/capture-screens.mjs` | Captures the screens of the sample mode into `docs/screens/`, 1280 and 390 pixels wide, dark and light. |

### 3. Key Decisions
- The middle column is a terminal: one fixed-width face, the marks a terminal coding agent prints, and colours that carry a meaning (done, failed, waiting). The app name is CMA Desk with its own icon; the Anthropic logo and the product name Claude Code are not used as a title.
- The frame around the terminal stays plain. A box is one fill and one thin border, and a state is bold text in its colour. There is no accent bar on a side, no card with one thick edge and no pill badge. The page uses the full width of the window.
- Every Hangul syllable is exactly two cells wide in the terminal column. D2Coding is a Reserved Font Name under the SIL OFL 1.1, so the subsets carry the family name `CMA Desk Mono`; bold Hangul is the regular file drawn bold by the browser (`CMA Desk Mono Wide`).
- Only the agent's text goes through Markdown. What the user typed and what a tool printed are put on the page as text, never as markup, and there is no inline style because the content security policy does not allow one.
- A file change is shown before it is allowed and after it is done: an edit as the lines it takes away and puts in, a write as its content, a read as one line that unfolds. A task list is plain text with `[x]` and `[ ]`, and the task in progress is the bold one. An attached image is a text chip (`[Image #1]`), not a thumbnail.
- An answer has a Copy button in the empty line under it, so the button takes no line of its own. It is there once the whole answer has arrived and copies the text as the agent wrote it (Markdown), as `/copy` does for the last answer. It shows while the pointer or the keyboard focus is on the answer, under the answer a turn ended with (the last row of the conversation), and always on a touch screen.
- A memory call is a row like a file call: `Memory(read /path)`, `Memory(write /path)`, `Memory(update /path)`. A write shows the text that was saved, an update the lines that changed, a read one line that unfolds, a list and a search their entries. The ID of the store, the marker lines around stored text and the note the service writes for the model are never shown.
- The memory dialog stands where the prompt stands and comes before a permission question, so text the user typed in it is not lost; the question waits behind it. A delete is asked about with Cancel as the first choice. While a request runs the buttons stay in place with `aria-disabled`, because a disabled button drops the focus to the page and Esc would stop working.
- A dialog can be answered without a keyboard. On a touch screen the hints about keys are hidden and the question dialog has buttons to confirm and to skip.
- Dark is the default theme. The light theme follows `prefers-color-scheme` and can be forced with `data-theme`. Narrower windows change the layout at 1100 and 760 pixels, and motion is reduced under `prefers-reduced-motion`.

### 4. Code Pointers
- `web/ui/styles.css` -- the comment at the top states the look; then fonts, colour variables, the frame and the media queries
- `web/ui/Transcript.jsx` -- how each kind of line of the conversation is drawn
- `web/ui/PermissionDialog.jsx` -- the permission question and its choices
- `web/ui/QuestionDialog.jsx` and `web/ui/PlanDialog.jsx` -- the dialogs of the custom tools
- `web/ui/MemoryDialog.jsx` -- `MemoryPanel`, the views of the dialog, and `MemoryDialog`, its requests and keys
- `web/ui/Markdown.jsx` -- the Markdown components and the link rule
- `web/ui/fonts/README.md` -- what each font file holds and where it comes from
- `scripts/capture-screens.mjs` -- how the pictures in the screens folder are made
- `docs/verification/ui.md` -- the recorded checks of the screen

### 5. Cross-references
- Related modules: [Frontend](frontend.md) for the state and the connection behind the screen, [Security](security.md) for the content security policy and the file rules
- Related ADRs: `docs/decisions/ADR-002-cma-memory-store-per-user.md` (the `/memory` dialog is where the user sees and controls what is kept). The other reasons behind the design are in `docs/superpowers/specs/2026-12-10-cma-desk-design.md`
- Related runbooks: `docs/runbook.md`

---

<a id="korean"></a>

# 한국어

### 1. 개요
화면은 터미널 모양입니다. 가운데 영역은 고정폭 글꼴의 대화와 입력 상자, 진행 줄이고 왼쪽 영역은 세션 목록이며 오른쪽 보조 창은 세션의 파일, Skills, MCP 서버를 보여 줍니다. 스타일은 모두 `web/ui/styles.css`에 직접 작성했고 다크와 라이트 테마가 있으며 CSS 프레임워크는 쓰지 않습니다.

### 2. 구성요소
| 구성요소 | 경로 | 목적 |
|---|---|---|
| 스타일시트 | `web/ui/styles.css` | 글꼴, 다크와 라이트 테마의 색 변수, 틀, 터미널 영역, 좁은 화면의 배치를 정의합니다. |
| 대화 | `web/ui/Transcript.jsx` | 터미널 코딩 에이전트가 출력하는 모양으로 대화를 표시합니다. |
| 입력 상자 | `web/ui/Prompt.jsx` | 글의 길이에 맞춰 커지는 입력란과 명령, Skill 메뉴가 있습니다. `@` 뒤에는 세션의 파일 목록을, bash 모드에서는 `!` 표시를, 상자 위에는 첨부한 것을 보여 줍니다. |
| 권한 확인 상자 | `web/ui/PermissionDialog.jsx` | 사용자의 허용이 필요한 도구 호출 앞에 묻는 상자입니다. 실행할 내용과 선택지를 보여 줍니다. |
| 선택 목록 | `web/ui/Picker.jsx` | 키보드로 항목 하나를 고르는 목록이고 터미널 모양으로 표시합니다. |
| 세션 목록 | `web/ui/Sidebar.jsx` | 왼쪽의 날짜별 세션 목록과 그 아래의 화면 설정, 로그인한 사용자를 표시합니다. |
| 보조 창 | `web/ui/SidePanel.jsx` | 오른쪽 창입니다. 에이전트가 저장한 파일, 쓸 수 있는 Skills, MCP 서버를 보여 줍니다. |
| 진행 줄 | `web/ui/StatusLine.jsx` | 에이전트가 일하는 동안 입력 상자 위에 보이는 줄입니다. 그 아래에 할 일 목록을 보여 줍니다. |
| 질문 대화상자 | `web/ui/QuestionDialog.jsx` | `AskUserQuestion`의 질문을 하나씩 보여 줍니다. 하나 고르기, 여러 개 고르기, 직접 입력, 건너뛰기가 있습니다. |
| 계획 대화상자 | `web/ui/PlanDialog.jsx` | `ExitPlanMode`의 계획과 진행할 모드의 선택지, 바꿀 점을 적는 줄을 보여 줍니다. |
| memory 대화상자 | `web/ui/MemoryDialog.jsx` | 입력 상자 자리에 열리는 `/memory` 대화상자입니다. memory 목록, 한 건의 편집, 새 memory, 삭제 전의 질문을 보여 줍니다. |
| 목록 | `web/ui/Lists.jsx` | 할 일 목록(`[x]`, `[ ]`)과 edit가 바꾸는 줄(`-`, `+`)입니다. 대화 기록과 대화상자가 함께 씁니다. |
| 입력 줄 | `web/ui/TextLine.jsx` | 대화상자 안에서 한 줄을 입력받습니다. 거절하는 이유, 질문의 답, 계획에서 바꿀 점에 씁니다. |
| Markdown | `web/ui/Markdown.jsx` | 에이전트의 글을 react-markdown과 remark-gfm으로 표시합니다. 글 안의 HTML은 요소로 만들지 않고 링크는 http와 https만 허용합니다. |
| 도구 표기 | `web/ui/format.js` | 도구 호출과 결과를 화면에 쓰는 방법을 정하고 항상 텍스트로 표시합니다. `memoryView`가 memory 도구의 결과에서 줄에 보일 내용을 만듭니다. |
| 글꼴 | `web/ui/fonts/` | 고정폭 글꼴 `CMA Desk Mono`(D2Coding의 서브셋), 틀에 쓰는 나눔스퀘어, 라이선스 문서 둘이 있습니다. |
| 아이콘 | `web/ui/icons/` | 원본 그림 `icon.svg`와 그것으로 만든 PNG 아이콘입니다. |
| 글꼴 빌드 | `scripts/build-fonts.py` | D2Coding의 서브셋을 만들고 가족 이름을 `CMA Desk Mono`로 설정합니다. |
| 아이콘 빌드 | `scripts/make-icons.mjs` | headless 브라우저로 `web/ui/icons/icon.svg`에서 PNG 아이콘을 만듭니다. |
| 화면 캡처 | `scripts/capture-screens.mjs` | 샘플 모드의 화면을 `docs/screens/`에 캡처합니다. 폭 1280과 390 픽셀, 다크와 라이트입니다. |

### 3. 주요 결정
- 가운데 영역은 터미널입니다. 고정폭 글꼴 하나, 터미널 코딩 에이전트가 출력하는 기호, 뜻이 있는 색(완료, 실패, 대기)을 씁니다. 앱 이름은 CMA Desk이고 자체 아이콘을 쓰며 Anthropic 로고와 Claude Code 제품명은 표지로 쓰지 않습니다.
- 터미널 주변의 틀은 단순하게 둡니다. 상자는 채움 하나와 가는 테두리 하나이고 상태는 그 색의 굵은 글씨로 표시합니다. 옆면 강조 막대, 한쪽만 굵은 테두리 카드, 알약형 배지는 쓰지 않습니다. 페이지는 창의 폭 전체를 씁니다.
- 터미널 영역에서 한글 한 자는 정확히 두 칸 폭입니다. D2Coding은 SIL OFL 1.1의 Reserved Font Name이므로 서브셋의 가족 이름은 `CMA Desk Mono`입니다. 굵은 한글은 Regular 파일을 브라우저가 굵게 표시합니다(`CMA Desk Mono Wide`).
- Markdown으로 표시하는 것은 에이전트의 글뿐입니다. 사용자가 입력한 글과 도구가 출력한 글은 마크업이 아닌 텍스트로 표시합니다. Content Security Policy가 허용하지 않으므로 inline style도 쓰지 않습니다.
- 파일 변경은 허용하기 전과 끝난 뒤에 보여 줍니다. edit는 빼는 줄과 넣는 줄로, write는 쓸 내용으로, read는 펼칠 수 있는 한 줄로 표시합니다. 할 일 목록은 `[x]`와 `[ ]`를 쓴 텍스트이고 진행 중인 일을 굵게 표시합니다. 첨부한 이미지는 축소 그림이 아니라 글(`[Image #1]`)로 표시합니다.
- 답에는 복사 버튼이 있습니다. 답 아래의 빈 줄 자리에 있어서 줄을 따로 차지하지 않습니다. 답이 모두 도착한 뒤에 나타나고 에이전트가 쓴 글(Markdown)을 그대로 복사합니다. `/copy`가 마지막 답에 하는 일과 같습니다. 포인터나 키보드 포커스가 그 답에 있을 때 보이고, 턴을 끝낸 답(대화의 마지막 줄인 답)에서는 포인터 없이도 보이며, 터치 화면에서는 항상 보입니다.
- memory 호출은 파일 호출과 같은 모양의 줄입니다. `Memory(read /경로)`, `Memory(write /경로)`, `Memory(update /경로)`처럼 표시합니다. write는 저장한 글을, update는 바뀐 줄을, read는 펼칠 수 있는 한 줄을, list와 search는 항목을 보여 줍니다. store의 ID, 저장된 글을 감싸는 표시 줄, 서비스가 모델에게 쓴 안내 문장은 표시하지 않습니다.
- memory 대화상자는 입력 상자 자리에 열리고 권한 질문보다 먼저 보입니다. 그래서 입력하던 글이 없어지지 않고 질문은 그 뒤에서 기다립니다. 삭제를 물을 때는 취소가 첫 선택지입니다. 요청이 진행되는 동안 버튼은 `aria-disabled`로 자리에 둡니다. 비활성화한 버튼은 포커스를 페이지로 넘겨서 Esc가 동작하지 않게 되기 때문입니다.
- 대화상자는 키보드 없이도 답할 수 있습니다. 터치 화면에서는 키 안내를 숨기고 질문 대화상자에 확인과 건너뛰기 버튼을 둡니다.
- 기본 테마는 다크입니다. 라이트 테마는 `prefers-color-scheme`을 따르고 `data-theme`으로 고정할 수 있습니다. 창이 좁아지면 폭 1100 픽셀과 760 픽셀에서 배치가 바뀌고 `prefers-reduced-motion`이면 움직임을 줄입니다.

### 4. 코드 포인터
- `web/ui/styles.css` -- 첫머리 주석이 화면의 방향을 설명합니다. 이어서 글꼴, 색 변수, 틀, media query가 있습니다
- `web/ui/Transcript.jsx` -- 대화의 줄 종류마다 표시하는 방법
- `web/ui/PermissionDialog.jsx` -- 권한 질문과 선택지
- `web/ui/QuestionDialog.jsx`, `web/ui/PlanDialog.jsx` -- custom tool의 대화상자
- `web/ui/MemoryDialog.jsx` -- 대화상자의 화면인 `MemoryPanel`과 요청과 키를 처리하는 `MemoryDialog`
- `web/ui/Markdown.jsx` -- Markdown 컴포넌트와 링크 규칙
- `web/ui/fonts/README.md` -- 글꼴 파일마다의 내용과 출처
- `scripts/capture-screens.mjs` -- screens 폴더의 그림을 만드는 방법
- `docs/verification/ui.md` -- 화면 확인 기록

### 5. 상호 참조
- 관련 모듈: 화면의 상태 관리와 스트림 연결은 [프론트엔드](frontend.md), Content Security Policy와 파일 규칙은 [보안](security.md)에 있습니다.
- 관련 ADR: `docs/decisions/ADR-002-cma-memory-store-per-user.md`(사용자가 저장된 내용을 보고 관리하는 곳이 `/memory` 대화상자입니다). 그 밖의 설계 이유는 `docs/superpowers/specs/2026-12-10-cma-desk-design.md`에 있습니다.
- 관련 런북: `docs/runbook.md`
