# CMA Desk

Claude Managed Agents for Amazon Bedrock(preview)으로 만든 에이전트를 브라우저에서 터미널처럼 쓰는 데모 앱입니다. 에이전트는 서울 공공데이터 MCP 서버, Amazon Bedrock AgentCore Web Search, Skills를 쓰고, 화면은 PWA로 설치해 앱처럼 씁니다.

접속 경로는 CloudFront, VPC origin, private subnet의 내부 ALB, EKS Pod 순서입니다. 에이전트의 도구는 서울 리전의 AgentCore Runtime(V2)에서 실행됩니다.

## 문서

- 설계: [docs/superpowers/specs/2026-12-10-cma-desk-design.md](docs/superpowers/specs/2026-12-10-cma-desk-design.md)
- 구현 계획: [docs/superpowers/plans/2026-12-10-cma-desk.md](docs/superpowers/plans/2026-12-10-cma-desk.md)
- 작업 규칙: [CLAUDE.md](CLAUDE.md)
