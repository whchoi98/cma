# CMA Desk

Claude Managed Agents for Amazon Bedrock(preview)으로 만든 에이전트를 브라우저에서 터미널처럼 쓰는 데모 앱입니다. 슬래시 명령, 권한 확인, 권한 모드 전환, 도구 호출 표시가 터미널의 코딩 에이전트와 같은 방식으로 동작합니다. PWA로 설치하면 앱처럼 씁니다.

에이전트는 세 가지를 씁니다. 서울 공공데이터 MCP 서버(인구, 혼잡도, 문화 행사 같은 서울시 데이터), Amazon Bedrock AgentCore Web Search(출처 링크가 붙는 웹 검색), Skills(차트, 브리핑, 보고서를 만드는 절차와 스크립트)입니다. 모델은 Opus 5.5, Sonnet 5.5, Haiku 5.5 가운데 화면에서 고릅니다.

접속 경로는 CloudFront, VPC origin, private subnet의 내부 ALB, EKS Pod 순서입니다. 에이전트의 도구는 서울 리전의 AgentCore Runtime(V2)에서 실행됩니다. 웹 검색 게이트웨이만 도쿄 리전에 있습니다.

![CMA Desk 화면: 대화와 도구 호출, 오른쪽에 파일과 Skills](docs/screens/desk-1280-dark-panel.png)

| 권한 확인 | 좁은 화면 |
| --- | --- |
| ![권한 확인 상자](docs/screens/desk-1280-light-dialog.png) | ![좁은 화면의 대화](docs/screens/desk-390-dark.png) |

## 문서

- 구성과 요청 흐름, 역할과 권한: [docs/architecture.md](docs/architecture.md)
- 배포, 사용자 추가, Skill 추가, 문제 해결, 정리: [docs/runbook.md](docs/runbook.md)
- 배포하며 확인한 기록: [docs/verification/](docs/verification/)
- 설계: [docs/superpowers/specs/2026-12-10-cma-desk-design.md](docs/superpowers/specs/2026-12-10-cma-desk-design.md)
- 구현 계획: [docs/superpowers/plans/2026-12-10-cma-desk.md](docs/superpowers/plans/2026-12-10-cma-desk.md)
- 작업 규칙: [CLAUDE.md](CLAUDE.md)
