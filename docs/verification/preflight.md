# Preflight

Run at 2026-12-10T08:21:27Z. Read-only. IDs are masked.

- [PASS] caller is an IAM role session
- [PASS] tool: node
- [PASS] tool: docker
- [PASS] tool: kubectl
- [PASS] tool: aws
- [PASS] tool: envsubst
- [PASS] tool: jq
- [PASS] node 24 (24 or later)
- [PASS] tool: docker buildx
- [PASS] kubectl context 'icn-eks-01' points at icn-eks-01 and lists namespaces
- [PASS] node pool 'general': 3 node subnet(s), none routes 0.0.0.0/0 to an internet gateway
- [PASS] 4 private subnets carry the internal-elb tag
- [PASS] CloudFront-VPCOrigins-Service-SG exists (sg-…4ca3)
- [PASS] cluster security group allows the shared backend group (sg-…fdb9) on port 8080
- [PASS] inference profile global.anthropic.claude-opus-5-5 is ACTIVE
- [PASS] inference profile global.anthropic.claude-sonnet-5-5 is ACTIVE
- [PASS] inference profile global.anthropic.claude-haiku-5-5 is ACTIVE
- [PASS] runtime seoul_opendata_mcp (seoul_opendata_mcp-…FDZ8) is READY, protocol MCP, no authorizer (IAM-signed calls)
- [SKIP] CMA endpoint check (the SDK is installed in Task 7)
- [PASS] AgentCore gateways can be listed in ap-northeast-1
- [PASS] no stack, runtime, gateway or namespace named cma-desk exists yet

Result: all checks passed.
