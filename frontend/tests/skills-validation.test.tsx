import { describe, expect, it } from 'vitest';
import { assertBodySize, contentFromDraft, draftFromContent, parseImportJSON, validateContent, validatePreference } from '../src/features/skills/validation';

const document = {
  applicability: ['适用'], inputRequirements: ['输入'], planningMethod: ['规划'], productPreservation: ['保持'],
  generationStrategy: ['生成'], refinementStrategy: ['精修'], checklist: ['检查'], outputStructure: ['输出'],
};
const content = () => ({ name: '名称', description: '', document: { ...document } });
const uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const packageValue = () => ({ format: 'personal-skill', schemaVersion: 1, source: { skillId: uuid, versionId: uuid, versionNumber: 1 }, skill: content(), digest: 'a'.repeat(64) });

describe('与后端一致的声明式文本边界', () => {
  it('接受边界值和原始空格，逐行编辑不偷偷归一化', () => {
    const value = { ...content(), name: '名'.repeat(120), description: '说'.repeat(1000), document: { ...document, checklist: Array(16).fill('条'.repeat(512)) } };
    expect(() => validateContent(value)).not.toThrow();
    const draft = draftFromContent(content()); draft.name = ' 名称 '; draft.document.checklist = ' 检查一 \n检查二';
    expect(contentFromDraft(draft)).toEqual({ name: ' 名称 ', description: '', document: { ...document, checklist: [' 检查一 ', '检查二'] } });
  });
  it('未修改的导入规则保留条目内换行，不在保存时悄悄拆条', () => {
    const original = { ...content(), document: { ...document, checklist: ['第一部分\n第二部分'] } };
    expect(contentFromDraft(draftFromContent(original), original)).toEqual(original);
  });
  it.each([
    ['名称上限', { ...content(), name: '名'.repeat(121) }],
    ['说明上限', { ...content(), description: '字'.repeat(1001) }],
    ['必填字段', { ...content(), document: { applicability: ['适用'] } }],
    ['未知字段', { ...content(), document: { ...document, execute: ['执行'] } }],
    ['空数组', { ...content(), document: { ...document, checklist: [] } }],
    ['空白规则', { ...content(), document: { ...document, checklist: ['  '] } }],
    ['每组十六条', { ...content(), document: { ...document, checklist: Array(17).fill('检查') } }],
    ['每条五百一十二字符', { ...content(), document: { ...document, checklist: ['字'.repeat(513)] } }],
    ['所有者伪造', { ...content(), ownerId: uuid }],
  ])('阻止超出后端约束：%s', (_label, value) => expect(() => validateContent(value)).toThrow());
  it.each(['```代码```', '<script>执行</script>', 'javascript:执行', '{{变量}}', '${变量}', '<%内容%>', '#!/bin/sh', '规则\u0000'])('声明式文本不接受代码容器或模板：%s', rule => {
    expect(() => validateContent({ ...content(), document: { ...document, checklist: [rule] } })).toThrow();
  });
  it('按 UTF-8 字节限制文档，而不是只按字符数量估算', () => {
    const large = { ...content(), document: Object.fromEntries(Object.keys(document).map(key => [key, Array(16).fill('字'.repeat(512))])) };
    expect(() => validateContent(large)).toThrow(/48 KiB/);
    expect(() => assertBodySize({ text: '字'.repeat(22000) })).toThrow(/64 KiB/);
  });
  it('导入保持整个原包，摘要内容交由服务器验证，不擅自重算', () => {
    const value = packageValue();
    expect(parseImportJSON(JSON.stringify(value, null, 2))).toEqual(value);
  });
  it.each([
    ['未知包字段', { ...packageValue(), script: '执行' }],
    ['未知来源字段', { ...packageValue(), source: { ...packageValue().source, ownerId: uuid } }],
    ['版本字符串', { ...packageValue(), source: { ...packageValue().source, versionNumber: '1' } }],
    ['摘要格式', { ...packageValue(), digest: 'untrusted' }],
    ['非法来源标识', { ...packageValue(), source: { ...packageValue().source, skillId: 'https://outside.test' } }],
    ['其他包格式', { ...packageValue(), format: 'script-package' }],
  ])('拒绝不受支持的导入：%s', (_label, value) => expect(() => parseImportJSON(JSON.stringify(value))).toThrow());
  it('偏好只能用显式布尔确认保存，名称和规则遵循后端边界', () => {
    expect(() => validatePreference({ name: '偏好', rule: '规则', confirmed: false })).toThrow(/确认/);
    expect(() => validatePreference({ name: '偏好', rule: '规则', confirmed: 'true' })).toThrow(/确认/);
    expect(() => validatePreference({ name: '偏好', rule: '字'.repeat(2001), confirmed: true })).toThrow(/2000/);
    expect(() => validatePreference({ name: '偏好', rule: '字'.repeat(2000), confirmed: true })).not.toThrow();
  });
});
