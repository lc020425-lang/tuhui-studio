import {describe,expect,it} from 'vitest';import {readFileSync} from 'node:fs';import path from 'node:path';
const css=readFileSync(path.resolve(__dirname,'../src/features/samples/samples.module.css'),'utf8');
describe('sample surfaces use the shared readable light tokens',()=>{
 it('uses scoped foreground, surface and muted tokens rather than low-contrast brown text',()=>{expect(css).toContain('--studio-ui-text');expect(css).toContain('--studio-ui-surface');expect(css).toContain('--studio-ui-muted');expect(css).not.toContain('#c2b39f');});
 it('limits legacy-host counter-rules to sample panels',()=>{expect(css).toContain('.panel[data-studio-ui]');expect(css).not.toMatch(/(?:^|\n)\s*(body|html|:root)\b/);});
});
