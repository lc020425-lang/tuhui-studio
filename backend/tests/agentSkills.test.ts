import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/utils/prisma', () => ({ prisma: {} }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import {
  applySkillsToPrompt,
  BUILTIN_AGENT_SKILLS,
  builtinSkill,
  normalizeAgentSkillInput,
  parseSkillFile,
  skillPromptConstraint,
  suiteSkillShape,
} from '../src/services/agentSkills';
import {
  cleanRefinedInstructions,
  normalizeRefinedSkill,
  parseGitHubSkillUrl,
  parseSkillFrontmatter,
  parseSkillMarkdown,
} from '../src/services/skillImport';
import { HttpError } from '../src/utils/httpError';

describe('agent skill normalisation', () => {
  it('only requires product-reference fidelity when a reference was provided', () => {
    expect(builtinSkill('main-detail-commerce')?.promptSuffix).toMatch(/^如提供参考图，/);
  });

  it('ships valid built-in skills, including the converted suite skills', () => {
    for (const builtin of BUILTIN_AGENT_SKILLS) {
      const skill = builtinSkill(builtin.id)!;
      expect(skill.source).toBe('builtin');
      expect(skill.instructions.length).toBeGreaterThan(10);
    }
    expect(BUILTIN_AGENT_SKILLS.filter(skill => skill.workspaces.includes('suite')).map(skill => skill.id))
      .toEqual(['main-detail-commerce', 'product-hero', 'detail-story', 'ecom-details-image']);
    expect(suiteSkillShape(builtinSkill('detail-story')!)).toMatchObject({ analysisFocus: ['材质与工艺细节', '用户使用场景', '可视化卖点和信任要素'] });
  });

  it('converts legacy ecommerce skill files that only carry structured fields', () => {
    const skill = normalizeAgentSkillInput({
      id: 'Legacy-Skill', name: '旧版套图', description: '旧格式',
      analysisFocus: ['卖点'], taskPlan: ['分析', '出图'], qualityRules: ['不夸大'],
    });
    expect(skill.id).toBe('legacy-skill');
    expect(skill.instructions).toContain('执行步骤：分析 → 出图');
    expect(skill.workspaces).toEqual(['agent']);
  });

  it('rejects bad ids, short rules and fake built-in sources', () => {
    expect(() => normalizeAgentSkillInput({ id: 'x', name: 'a', instructions: '足够长的执行规则文本' })).toThrow(HttpError);
    expect(() => normalizeAgentSkillInput({ id: 'valid-id', name: 'a', instructions: '短' })).toThrow('过短');
    expect(normalizeAgentSkillInput({ id: 'not-builtin', name: 'a', instructions: '足够长的执行规则文本', source: 'builtin' }).source).toBe('json');
    expect(normalizeAgentSkillInput({ id: 'product-hero', name: 'a', instructions: '足够长的执行规则文本', source: 'builtin' }).source).toBe('builtin');
  });

  it('keeps defaults within supported values', () => {
    const skill = normalizeAgentSkillInput({
      id: 'cfg-skill', name: '配置', instructions: '足够长的执行规则文本',
      workspaces: ['workspace', 'nope'], defaultConfig: { size: '3:4', quality: 'ultra', count: 9 }, action: 'edit',
    });
    expect(skill.workspaces).toEqual(['workspace']);
    expect(skill.defaultConfig).toEqual({ ratio: '3:4' });
    expect(skill.action).toBe('edit');
  });

  it('appends compact constraints without exceeding the prompt limit', () => {
    const hero = builtinSkill('product-hero')!;
    expect(applySkillsToPrompt('白底主图', [hero])).toBe(`白底主图\n\n${hero.promptSuffix}`);
    expect(applySkillsToPrompt('a'.repeat(5000), [hero]).length).toBeLessThanOrEqual(4000);
    expect(skillPromptConstraint({ promptSuffix: '', instructions: '第一条\n第二条' })).toBe('第一条 第二条');
  });

  it('accepts the documented skill file shapes', () => {
    expect(parseSkillFile([{ id: 'a' }])).toHaveLength(1);
    expect(parseSkillFile({ skills: [{ id: 'a' }, { id: 'b' }] })).toHaveLength(2);
    expect(parseSkillFile({ id: 'single' })).toHaveLength(1);
    expect(() => parseSkillFile('nope')).toThrow(HttpError);
  });
});

describe('GitHub SKILL.md import', () => {
  it('parses repository, tree, blob and raw locations', () => {
    expect(parseGitHubSkillUrl('https://github.com/acme/skills')).toEqual({ owner: 'acme', repository: 'skills', mode: 'repository' });
    expect(parseGitHubSkillUrl('https://github.com/acme/skills/tree/main/packs/photo')).toMatchObject({ ref: 'main', path: 'packs/photo', mode: 'tree' });
    expect(parseGitHubSkillUrl('https://github.com/acme/skills/blob/v1/photo/SKILL.md')).toMatchObject({ ref: 'v1', path: 'photo/SKILL.md', mode: 'blob' });
    expect(parseGitHubSkillUrl('https://raw.githubusercontent.com/acme/skills/abc/photo/SKILL.md')).toMatchObject({ ref: 'abc', mode: 'blob' });
    expect(() => parseGitHubSkillUrl('http://github.com/acme/skills')).toThrow(HttpError);
    expect(() => parseGitHubSkillUrl('https://gitlab.com/acme/skills')).toThrow(HttpError);
    expect(() => parseGitHubSkillUrl('https://github.com/acme/skills/blob/main/README.md')).toThrow('SKILL.md');
  });

  it('reads the front-matter subset SKILL.md files use', () => {
    const { values, body } = parseSkillFrontmatter([
      '---',
      'name: product-photo',
      'description: "Shoot clean product photos"',
      'keywords: [产品, 白底]',
      'workspaces:',
      '  - workspace',
      '  - agent',
      'metadata:',
      '  license: MIT',
      'notes: |',
      '  line one',
      '  line two',
      '---',
      '# Product photo',
      'Use soft light.',
    ].join('\n'));
    expect(values).toMatchObject({
      name: 'product-photo',
      description: 'Shoot clean product photos',
      keywords: ['产品', '白底'],
      workspaces: ['workspace', 'agent'],
      metadata: { license: 'MIT' },
      notes: 'line one\nline two',
    });
    expect(body).toBe('# Product photo\nUse soft light.');
  });

  it('turns SKILL.md into a disabled draft pinned to its commit', () => {
    const draft = parseSkillMarkdown('---\nname: Product Photo\ndescription: Clean shots\nlicense: MIT\n---\n# Product Photo\nKeep the product sharp and centred.', {
      repository: 'acme/skills', ref: 'a'.repeat(40), path: 'photo/SKILL.md', url: 'https://github.com/acme/skills/blob/x/photo/SKILL.md',
    });
    expect(draft).toMatchObject({ id: 'gh-skills-photo', name: 'Product Photo', enabled: false, source: 'github', sourceCommit: 'a'.repeat(40), license: 'MIT' });
    expect(draft.sourceContentHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('only accepts refined skills that are Chinese creative rules without technical setup', () => {
    const good = {
      name: '产品白底图', description: '生成干净的电商白底图', plannerSummary: '需要白底主图时使用',
      instructions: '商品居中\n背景纯白\n柔和布光\n保留真实材质', promptSuffix: '白底、居中、柔光',
      keywords: ['白底', '主图'], workspaces: ['workspace', 'suite'], action: 'generate', requiresReference: false,
    };
    expect(normalizeRefinedSkill(good)).toMatchObject({ name: '产品白底图', workspaces: ['workspace'] });
    expect(normalizeRefinedSkill({ ...good, instructions: '商品居中\n运行 npm install sharp\n背景纯白' })).toBeNull();
    expect(normalizeRefinedSkill({ ...good, name: 'Photo' })).toBeNull();
    expect(cleanRefinedInstructions('1. 商品居中\n```bash\ncurl x\n```\n- 设置 API_KEY=abc\n2. 背景纯白')).toBe('商品居中\n背景纯白');
  });
});
