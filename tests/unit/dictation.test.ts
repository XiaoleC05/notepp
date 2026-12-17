import { describe, expect, it } from 'vitest';
import { joinDictation, tidyDictationText } from '../../src/shared/dictation';

function session(segments: string[], pauses: number[]): string {
  return segments.reduce(
    (text, segment, index) => (index === 0 ? tidyDictationText(segment) : joinDictation(text, segment, { pauseMs: pauses[index - 1] })),
    '',
  );
}

describe('tidyDictationText', () => {
  it('collapses stray spaces and repeated punctuation without touching the words', () => {
    expect(tidyDictationText('  你好，，  世界。。 ')).toBe('你好，世界。');
    expect(tidyDictationText('请把 report   发给我！！')).toBe('请把 report 发给我！');
  });

  it('drops only standalone hesitation fillers (嗯/呃/唔/额), never matching words', () => {
    expect(tidyDictationText('嗯，我想说，呃，这个功能可以。')).toBe('我想说，这个功能可以。');
    expect(tidyDictationText('嗯嗯。')).toBe('');
    expect(tidyDictationText('金额和额度都不要动。')).toBe('金额和额度都不要动。');
    expect(tidyDictationText('这个问题比较复杂。')).toBe('这个问题比较复杂。');
  });

  it('leaves normal sentence punctuation in place', () => {
    expect(tidyDictationText('今天下午三点开会。')).toBe('今天下午三点开会。');
    expect(tidyDictationText('你准备好了吗？')).toBe('你准备好了吗？');
  });
});

describe('joinDictation across VAD segments', () => {
  it('softens the period after a measured 500ms pause into a comma (zh_daily)', () => {
    expect(joinDictation('今天下午三点开会。', '请提前准备好项目进度报告。', { pauseMs: 500 }))
      .toBe('今天下午三点开会，请提前准备好项目进度报告。');
  });

  it('keeps the period when the measured pause is long', () => {
    expect(joinDictation('今天下午三点开会。', '请提前准备好项目进度报告。', { pauseMs: 1000 }))
      .toBe('今天下午三点开会。请提前准备好项目进度报告。');
  });

  it('joins a strong connective after a long think-pause (mixed_meeting)', () => {
    expect(joinDictation(
      '请把这份报告在 Friday 下午三点之前发给我。',
      '并且抄送 design team 和 marketing 的同事。',
      { pauseMs: 1200 },
    )).toBe('请把这份报告在 Friday 下午三点之前发给我，并且抄送 design team 和 marketing 的同事。');
  });

  it('does not bridge a long pause with a clause opener that starts a fresh sentence', () => {
    expect(joinDictation(
      '文字就会出现在当前的光标位置。',
      '如果识别有误，可以直接修改，不需要切换窗口。',
      { pauseMs: 1100 },
    )).toBe('文字就会出现在当前的光标位置。如果识别有误，可以直接修改，不需要切换窗口。');
    expect(joinDictation('延迟很高。', '当然，任何模型都可能出错。', { pauseMs: 1000 }))
      .toBe('延迟很高。当然，任何模型都可能出错。');
  });

  it('keeps a real sentence boundary after a 600ms pause when the trailing clause is complete (zh_long)', () => {
    expect(joinDictation(
      '还要写明每一项任务的负责人和完成时间。',
      '在移动办公的场景中，离线识别能够保护隐私，也能避免网络不稳定带来的延迟。',
      { pauseMs: 600 },
    )).toBe('还要写明每一项任务的负责人和完成时间。在移动办公的场景中，离线识别能够保护隐私，也能避免网络不稳定带来的延迟。');
    expect(joinDictation(
      '在移动办公的场景中，离线识别能够保护隐私，也能避免网络不稳定带来的延迟。',
      '当然，任何模型都可能出错，特别是遇到人名、专业术语和中英文混说的时候。',
      { pauseMs: 600 },
    )).toBe('在移动办公的场景中，离线识别能够保护隐私，也能避免网络不稳定带来的延迟。当然，任何模型都可能出错，特别是遇到人名、专业术语和中英文混说的时候。');
    expect(joinDictation(
      '当然，任何模型都可能出错，特别是遇到人名、专业术语和中英文混说的时候。',
      '因此，我们需要保留原始录音，方便之后核对。',
      { pauseMs: 600 },
    )).toBe('当然，任何模型都可能出错，特别是遇到人名、专业术语和中英文混说的时候。因此，我们需要保留原始录音，方便之后核对。');
  });

  it('softens a full sentence when the clause after its last comma is still short', () => {
    expect(joinDictation('我们打开悬浮笔记，按住快捷键开始说话，松开以后。', '文字就会出现在当前的光标位置。', { pauseMs: 500 }))
      .toBe('我们打开悬浮笔记，按住快捷键开始说话，松开以后，文字就会出现在当前的光标位置。');
    expect(joinDictation('它不仅要包含讨论的结论。', '还要写明每一项任务的负责人和完成时间。', { pauseMs: 500 }))
      .toBe('它不仅要包含讨论的结论，还要写明每一项任务的负责人和完成时间。');
  });

  it('rebuilds comma-separated clauses from short ASR segments (zh_dictation pause pattern)', () => {
    expect(session(
      ['我们打开悬浮笔记。', '按住快捷键开始说话。', '松开以后。', '文字就会出现在当前的光标位置。'],
      [500, 600, 500],
    )).toBe('我们打开悬浮笔记，按住快捷键开始说话，松开以后，文字就会出现在当前的光标位置。');
  });

  it('keeps sentence boundaries when the measured pauses are long', () => {
    expect(session(
      ['离线语音输入的好处是，网络断开的时候也能继续工作。', '我们打开悬浮笔记。', '如果识别有误，可以直接修改。'],
      [1000, 1100],
    )).toBe('离线语音输入的好处是，网络断开的时候也能继续工作。我们打开悬浮笔记。如果识别有误，可以直接修改。');
  });

  it('never changes a question or exclamation mark', () => {
    expect(joinDictation('你准备好了吗？', '我们马上出发。', { pauseMs: 500 })).toBe('你准备好了吗？我们马上出发。');
    expect(joinDictation('太好了！', '我们出发吧。', { pauseMs: 500 })).toBe('太好了！我们出发吧。');
  });

  it('joins clauses already ending in comma/colon and strips a duplicated leading comma', () => {
    expect(joinDictation('我们计划先做调研，', '然后再开始设计。', { pauseMs: 1000 })).toBe('我们计划先做调研，然后再开始设计。');
    expect(joinDictation('分工如下：', '你负责正文，我负责标题。', { pauseMs: 1000 })).toBe('分工如下：你负责正文，我负责标题。');
    expect(joinDictation('我们出发吧。', '，顺便买点水果。', { pauseMs: 500 })).toBe('我们出发吧，顺便买点水果。');
    expect(joinDictation('请把这份报告发给我。', '并且抄送设计团队。', { pauseMs: 600 })).toBe('请把这份报告发给我，并且抄送设计团队。');
  });

  it('handles mixed English with a real word space and an ASCII comma', () => {
    expect(joinDictation('Let me check the report.', 'and then I will send it to you.', { pauseMs: 500 }))
      .toBe('Let me check the report, and then I will send it to you.');
    expect(joinDictation('Let me check the report.', 'and then I will send it to you.', { pauseMs: 1100 }))
      .toBe('Let me check the report, and then I will send it to you.');
    expect(joinDictation('The report is ready.', 'Please review it before Friday.', { pauseMs: 1100 }))
      .toBe('The report is ready. Please review it before Friday.');
  });

  it('without pause metadata falls back to short clause or connective cues', () => {
    expect(joinDictation('你好。', '请多关照。')).toBe('你好，请多关照。');
    expect(joinDictation('这个方案已经写清楚了所有需要修改的地方。', '请你在明天之前确认。'))
      .toBe('这个方案已经写清楚了所有需要修改的地方。请你在明天之前确认。');
    expect(joinDictation('这个方案已经写清楚了所有需要修改的地方。', '不过还有一件事要确认。'))
      .toBe('这个方案已经写清楚了所有需要修改的地方，不过还有一件事要确认。');
  });

  it('adds a comma when the ASR final has no terminal punctuation and both sides are Chinese', () => {
    expect(joinDictation('我们开始吧', '先检查一遍', { pauseMs: 500 })).toBe('我们开始吧，先检查一遍');
    expect(joinDictation('我们开始吧', '先检查一遍', { pauseMs: 1100 })).toBe('我们开始吧。先检查一遍');
    expect(joinDictation('hello', 'world', { pauseMs: 500 })).toBe('hello world');
  });

  it('is idempotent on an unchanged segment and skips filler-only segments', () => {
    const once = joinDictation('今天下午三点开会。', '请提前准备好项目进度报告。', { pauseMs: 500 });
    expect(joinDictation(once, '嗯。', { pauseMs: 500 })).toBe(once);
    expect(joinDictation('好的。', '', { pauseMs: 500 })).toBe('好的。');
    expect(joinDictation('', '第一句。', { pauseMs: 500 })).toBe('第一句。');
  });
});
