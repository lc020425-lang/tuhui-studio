import { describe, expect, it } from 'vitest';
import { buildCodexPlanningPrompt, AgentTaskRequest } from '../src/services/agentOrchestrator';
import { EcommerceSkill, ProductSuitePromptItem } from '../src/services/visionPrompt';

const request: AgentTaskRequest = {
  userId: 'user-1',
  product: '真实商品',
  productImage: 'data:image/png;base64,cHJvZHVjdA==',
  productImages: [
    'data:image/png;base64,cHJvZHVjdC0x',
    'data:image/png;base64,cHJvZHVjdC0y',
  ],
  referenceImages: ['data:image/png;base64,cmVmZXJlbmNl'],
  platform: 'amazon',
  requirement: '保留商品原有蓝色，不添加文字',
  skillId: 'test-skill',
  provider: 'test-provider',
  model: 'test-model',
  count: 2,
  mainCount: 1,
  detailCount: 1,
  width: 1024,
  height: 1024,
};

const skill: EcommerceSkill = {
  id: 'test-skill',
  name: '测试 Skill',
  description: '测试',
  analysisFocus: ['真实商品事实'],
  taskPlan: ['分析', '规划'],
  qualityRules: ['禁止臆造'],
};

const visualPlan: ProductSuitePromptItem[] = [
  {
    imageType: 'main',
    scene: '主图',
    goal: '点击率',
    prompt: '真实商品主图，保持蓝色和结构',
    negativePrompt: '错误颜色，假文字',
    size: '1024x1024',
  },
  {
    imageType: 'sub',
    scene: '细节图',
    goal: '展示细节',
    prompt: '真实商品结构特写',
    negativePrompt: '虚构配件',
    size: '1024x1024',
  },
];

describe('ecommerce Agent planning prompt', () => {
  it('hands Codex the grounded visual plan, platform, material roles, and user requirement', () => {
    const prompt = buildCodexPlanningPrompt(request, skill, visualPlan);

    expect(prompt).toContain('Target platform: amazon');
    expect(prompt).toContain('1 main images followed by 1 PDP detail images');
    expect(prompt).toContain('PDP detail images must be 1024x1792');
    expect(prompt).toContain('Authoritative product views analysed: 2');
    expect(prompt).toContain('Style-only references analysed: 1');
    expect(prompt).toContain('保留商品原有蓝色，不添加文字');
    expect(prompt).toContain('真实商品主图，保持蓝色和结构');
    expect(prompt).toContain('Style references can influence only composition');
    expect(prompt).toContain('Never copy a reference product');
  });
});
