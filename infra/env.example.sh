# Names of the values the deployment scripts need. This file holds no real value.
# `scripts/preflight.sh --emit-env` writes the real ones to infra/env.local.sh,
# which is ignored by git. Never copy a real value into a tracked file.

export AWS_REGION="ap-northeast-2"            # every resource except the web search gateway
export WEB_SEARCH_REGION="ap-northeast-1"     # AgentCore Web Search gateway
export CLUSTER_NAME="icn-eks-01"              # EKS cluster that runs the web Pod
export KUBE_CONTEXT=""                        # kubectl context of that cluster
export VPC_ID=""                              # VPC of the cluster
export ALB_SUBNET_IDS=""                      # private subnets for the internal ALB, comma separated
export VPC_ORIGIN_SG_ID=""                    # CloudFront-VPCOrigins-Service-SG
export CLUSTER_SG_ID=""                       # cluster security group (Pod traffic)
export ALB_BACKEND_SG_ID=""                   # shared backend group of the AWS Load Balancer Controller
export SEOUL_MCP_RUNTIME_ID=""                # AgentCore Runtime ID of seoul_opendata_mcp
