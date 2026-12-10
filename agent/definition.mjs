// The CMA agent of CMA Desk, as the create-agent request body.
import { toolsForMode, defaultModel } from '../web/modes.js';

export const AGENT_NAME = 'cma-desk';
export const SKILLS_MOUNT = '/mnt/skills';

export function buildAgentDefinition({ sessionRoleArn, seoulGatewayArn, webGatewayArn, bucket, system, region = 'ap-northeast-2' }) {
  const required = { sessionRoleArn, seoulGatewayArn, webGatewayArn, bucket, system };
  for (const [key, value] of Object.entries(required)) {
    if (typeof value !== 'string' || value === '') throw new Error(`agent definition needs ${key}`);
  }
  return {
    name: AGENT_NAME,
    description: 'CMA Desk: Seoul open data, web search and skills behind a terminal-style web app.',
    model: defaultModel().id,
    execution_identity: { type: 'aws_role', role_arn: sessionRoleArn },
    system,
    mcp_servers: [
      { type: 'aws_agentcore_gateway', name: 'seoul', gateway_arn: seoulGatewayArn },
      { type: 'aws_agentcore_gateway', name: 'web', gateway_arn: webGatewayArn },
    ],
    tools: toolsForMode('ask'),
    skills: [{ type: 's3_mount', s3_uri: `s3://${bucket}/skills/`, region, mount_path: SKILLS_MOUNT }],
  };
}
