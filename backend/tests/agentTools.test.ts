import { describe, expect, it } from 'vitest';
import { parseAgentReply, isTerminalImageStatus } from '../src/services/agentTools';

/**
 * 标记块解析是 Agent 编排的入口：解析错要么漏图（用户以为坏了），
 * 要么多图（白扣额度）。这里把容易回归的边界固化成用例。
 *
 * 注意实现语义：`images` 是**按 count 展开后的逐张请求**，每条 count 恒为 1，
 * 不是「一条带 count 的请求」。判断张数要看数组长度。
 */

const block = (json: string) => `<<<IMAGE_GEN\n${json}\n>>>`;

describe('parseAgentReply', () => {
  it('抽出单个合法标记块，并从正文中移除', () => {
    const reply = parseAgentReply(`我来帮你出一张图。\n${block('{"prompt":"a white ceramic mug","count":1}')}\n请稍等。`);
    expect(reply.images).toHaveLength(1);
    expect(reply.images[0]).toEqual({ prompt: 'a white ceramic mug', count: 1 });
    expect(reply.text).toContain('我来帮你出一张图。');
    expect(reply.text).toContain('请稍等。');
    expect(reply.text).not.toContain('IMAGE_GEN');
  });

  it('没有标记块时原样返回正文，不产生出图请求', () => {
    const reply = parseAgentReply('这只是一个关于出图的问题，不需要真的生成。');
    expect(reply.images).toHaveLength(0);
    expect(reply.text).toBe('这只是一个关于出图的问题，不需要真的生成。');
  });

  it('坏 JSON 整块保留为文本，绝不让整轮失败', () => {
    const reply = parseAgentReply(`说明\n${block('{"prompt": "missing quote}')}\n结尾`);
    expect(reply.images).toHaveLength(0);
    // 坏块不该被静默吞掉，用户应能看到模型到底输出了什么
    expect(reply.text).toContain('IMAGE_GEN');
  });

  it('空 prompt 的块不产生出图请求', () => {
    const reply = parseAgentReply(`正文${block('{"prompt":"   ","count":2}')}尾巴`);
    expect(reply.images).toHaveLength(0);
  });

  it('count 缺省或非法时按 1 处理', () => {
    expect(parseAgentReply(block('{"prompt":"a cat"}')).images).toHaveLength(1);
    expect(parseAgentReply(block('{"prompt":"a cat","count":0}')).images).toHaveLength(1);
    expect(parseAgentReply(block('{"prompt":"a cat","count":-5}')).images).toHaveLength(1);
    expect(parseAgentReply(block('{"prompt":"a cat","count":"abc"}')).images).toHaveLength(1);
  });

  it('count 决定展开张数', () => {
    const reply = parseAgentReply(block('{"prompt":"a cat","count":3}'));
    expect(reply.images).toHaveLength(3);
    // 每张都是独立请求，prompt 相同
    expect(reply.images.every(item => item.prompt === 'a cat')).toBe(true);
    expect(reply.images.every(item => item.count === 1)).toBe(true);
  });

  it('单块 count 超过上限时被截断到 4 张', () => {
    const reply = parseAgentReply(block('{"prompt":"a cat","count":99}'));
    expect(reply.images).toHaveLength(4);
  });

  it('多个块合计不超过一轮上限', () => {
    const content = [
      block('{"prompt":"first","count":3}'),
      block('{"prompt":"second","count":3}'),
    ].join('\n');
    const reply = parseAgentReply(content);
    expect(reply.images.length).toBeLessThanOrEqual(4);
    // 第一块拿满 3 张，第二块只剩 1 张配额
    expect(reply.images.filter(item => item.prompt === 'first')).toHaveLength(3);
    expect(reply.images.filter(item => item.prompt === 'second')).toHaveLength(1);
  });

  it('配额耗尽后的块不再产生图片', () => {
    const content = [
      block('{"prompt":"first","count":4}'),
      block('{"prompt":"second","count":1}'),
    ].join('\n');
    const reply = parseAgentReply(content);
    expect(reply.images).toHaveLength(4);
    expect(reply.images.every(item => item.prompt === 'first')).toBe(true);
  });

  it('支持自定义上限', () => {
    const reply = parseAgentReply(block('{"prompt":"a cat","count":3}'), 2);
    expect(reply.images).toHaveLength(2);
  });

  it('非字符串输入不抛错', () => {
    expect(() => parseAgentReply(undefined as unknown as string)).not.toThrow();
    expect(parseAgentReply(undefined as unknown as string).images).toHaveLength(0);
  });

  it('prompt 超长时被截断，避免撑爆上游请求', () => {
    const long = 'x'.repeat(5000);
    const reply = parseAgentReply(block(JSON.stringify({ prompt: long, count: 1 })));
    expect(reply.images).toHaveLength(1);
    expect(reply.images[0].prompt.length).toBeLessThanOrEqual(1000);
  });

  it('标记块跨行、带前后空白与 CRLF 也能识别', () => {
    const content = '说明\r\n<<<IMAGE_GEN\r\n  {"prompt":"a red apple","count":1}  \r\n>>>\r\n结束';
    const reply = parseAgentReply(content);
    expect(reply.images).toHaveLength(1);
    expect(reply.images[0].prompt).toBe('a red apple');
    expect(reply.text).toBe('说明\r\n\r\n结束');
  });

  it('块与块紧贴（无分隔符）时逐个解析', () => {
    const content = block('{"prompt":"first","count":1}') + block('{"prompt":"second","count":1}');
    const reply = parseAgentReply(content);
    expect(reply.images.map(item => item.prompt)).toEqual(['first', 'second']);
    expect(reply.text).toBe('');
  });

  it('正文里的裸 < 与 << 不会被误判成标记', () => {
    const reply = parseAgentReply('当 a < b 且 x << y 时，这不是标记块。');
    expect(reply.images).toHaveLength(0);
    expect(reply.text).toBe('当 a < b 且 x << y 时，这不是标记块。');
  });

  it('未收尾的标记块（缺 >>>）当作普通文本', () => {
    const reply = parseAgentReply('正文\n<<<IMAGE_GEN\n{"prompt":"a cat","count":1}\n');
    expect(reply.images).toHaveLength(0);
    expect(reply.text).toContain('IMAGE_GEN');
  });

  it('合法块与坏块混排：好的照出，坏的保留原文', () => {
    const content = [
      block('{"prompt":"good","count":1}'),
      block('{broken json'),
      '尾巴',
    ].join('\n');
    const reply = parseAgentReply(content);
    expect(reply.images).toHaveLength(1);
    expect(reply.images[0].prompt).toBe('good');
    expect(reply.text).toContain('{broken json');
    expect(reply.text).toContain('尾巴');
    // 合法块已被移除
    expect(reply.text).not.toContain('"prompt":"good"');
  });
});

describe('isTerminalImageStatus', () => {
  it('只有 completed / failed 是终态', () => {
    expect(isTerminalImageStatus('completed')).toBe(true);
    expect(isTerminalImageStatus('failed')).toBe(true);
    expect(isTerminalImageStatus('pending')).toBe(false);
    expect(isTerminalImageStatus('running')).toBe(false);
  });
});
