import { HttpError } from '../../utils/httpError';
import {
  researchPlatformStyles,
  searchWeb,
  webSearchConfigured,
  type ResearchPlatformStylesInput,
  type TrendBrief,
  type TrendSearchDeps,
  type WebSearchResult,
} from '../trendSearch';

export const MCP_TOOL_VERSION = 1;
export const WEB_SEARCH_TOOL_NAME = 'web_search';
export const RESEARCH_PLATFORM_STYLES_TOOL_NAME = 'research_platform_styles';

export interface McpToolDefinition {
  name: string;
  version: number;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
}

/**
 * In-process MCP tool catalog owned by the ecommerce orchestrator.
 * This is not a stdio MCP server and is never handed to the planner as a live tool.
 * The planner only receives the research result as prompt context.
 */
export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: WEB_SEARCH_TOOL_NAME,
    version: MCP_TOOL_VERSION,
    description: 'Search the public web for current pages. Prefer research_platform_styles for ecommerce visual trends.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: RESEARCH_PLATFORM_STYLES_TOOL_NAME,
    version: MCP_TOOL_VERSION,
    description: 'Research hot visual style types for a product category on a commerce platform. Returns style cues only; never copy products, shops, logos, people, packaging, or on-image text.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', minLength: 1, maxLength: 40 },
        category: { type: 'string', minLength: 1, maxLength: 80 },
        optional: { type: 'boolean' },
      },
      required: ['platform', 'category'],
      additionalProperties: false,
    },
  },
];

export function listMcpTools(): McpToolDefinition[] {
  return MCP_TOOLS.map(tool => ({
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...tool.inputSchema.properties },
    },
  }));
}

export function mcpWebSearchReady(env?: TrendSearchDeps['env']): boolean {
  return webSearchConfigured(env);
}

export async function callMcpTool(
  name: string,
  input: unknown,
  deps: TrendSearchDeps = {},
): Promise<WebSearchResult | TrendBrief> {
  if (name === WEB_SEARCH_TOOL_NAME) {
    const query = input && typeof input === 'object' && !Array.isArray(input) && typeof (input as { query?: unknown }).query === 'string'
      ? (input as { query: string }).query
      : '';
    return searchWeb(query, deps);
  }
  if (name === RESEARCH_PLATFORM_STYLES_TOOL_NAME) {
    const body = input && typeof input === 'object' && !Array.isArray(input)
      ? input as ResearchPlatformStylesInput
      : { platform: '', category: '' };
    return researchPlatformStyles({
      platform: body.platform,
      category: body.category,
      optional: body.optional !== false,
    }, deps);
  }
  throw new HttpError(400, `Unknown MCP tool: ${name}`);
}

export async function researchSuiteStyles(
  platform: string,
  category: string,
  enabled = false,
  deps: TrendSearchDeps = {},
): Promise<TrendBrief> {
  return researchPlatformStyles({ platform, category, optional: true, enabled }, deps);
}
