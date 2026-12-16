import { describe, expect, it } from 'vitest';
import { deriveTitle, displayTitle, UNTITLED } from '../../src/shared/title';

describe('note title derivation', () => {
  it('uses the first meaningful line and strips markdown decoration', () => {
    expect(deriveTitle('# **周五的想法**\n\n正文')).toBe('周五的想法');
    expect(deriveTitle('> 一句引用\n正文')).toBe('一句引用');
    expect(deriveTitle('- [x] 完成产品方案')).toBe('完成产品方案');
    expect(deriveTitle('看看 [这个链接](https://example.com)')).toBe('看看 这个链接');
    expect(deriveTitle('使用 `note++` 记录')).toBe('使用 note++ 记录');
  });

  it('skips decoration-only lines and empty content', () => {
    expect(deriveTitle('---\n\n```js\nconst a = 1\n```')).toBe('const a = 1');
    expect(deriveTitle('   \n\n')).toBe(UNTITLED);
  });

  it('truncates very long titles by Unicode code point', () => {
    const title = deriveTitle('长'.repeat(60));
    expect(Array.from(title)).toHaveLength(49);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('displayTitle', () => {
  it('prefers a non-empty explicit title over the body fallback', () => {
    expect(displayTitle('  自定义   标题  ', '# 正文首行\n\n正文')).toBe('自定义 标题');
    expect(displayTitle('', '# 正文首行\n\n正文')).toBe('正文首行');
    expect(displayTitle('   ', '')).toBe(UNTITLED);
  });
});
