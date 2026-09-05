import { describe, expect, it } from 'vitest';
import { applyImageStyle, imageStylePrefix } from '../src/services/aiProviders/imageStyles';

describe('imageStyles', () => {
  it('passes the user prompt through without a style prefix', () => {
    expect(applyImageStyle('生成一张产品图，我是temu运营', 'lifestyle')).toBe('生成一张产品图，我是temu运营');
    expect(imageStylePrefix('catalog')).toBe('');
  });
});
