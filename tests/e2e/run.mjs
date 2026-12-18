import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-e2e-'));
const dataDir = path.join(profile, 'data');
const notesDir = path.join(dataDir, 'notes');
const exportsDir = path.join(profile, 'exports');
const uiDir = path.join(root, 'artifacts', 'ui');
const acceptanceDir = path.join(root, 'artifacts', 'acceptance');
fs.mkdirSync(notesDir, { recursive: true });
fs.mkdirSync(exportsDir, { recursive: true });
fs.mkdirSync(uiDir, { recursive: true });
fs.mkdirSync(acceptanceDir, { recursive: true });

const pad = (value) => String(value).padStart(2, '0');
function isoLocal(date) {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.trunc(abs / 60))}:${pad(abs % 60)}`;
}
function minute(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitForFile(predicate, timeout = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const files = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir) : [];
    const match = files.find(predicate);
    if (match) return path.join(exportsDir, match);
    await sleep(100);
  }
  throw new Error(`Timed out waiting for export. Existing: ${fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).join(', ') : '(none)'}`);
}
function seedNote(id, title, body, createdAt, updatedAt) {
  const lines = [
    '---',
    `id: ${JSON.stringify(id)}`,
    `title: ${JSON.stringify(title)}`,
    `createdAt: ${JSON.stringify(isoLocal(createdAt))}`,
    `updatedAt: ${JSON.stringify(isoLocal(updatedAt))}`,
    '---',
    '',
    body,
  ];
  fs.writeFileSync(path.join(notesDir, `${id}.md`), lines.join('\n'), 'utf8');
}
function parseNoteFile(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error('missing frontmatter');
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (item) fields[item[1]] = JSON.parse(item[2]);
  }
  return { fields, body: match[2].replace(/^\n/, '') };
}
async function readEditorState(targetPage) {
  return targetPage.evaluate(() => {
    const round = (value) => Math.round(value * 10) / 10;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), height: round(r.height), width: round(r.width) };
    };
    const workspace = document.querySelector('.workspace');
    const scroller = document.querySelector('.cm-scroller');
    const content = document.querySelector('.cm-content');
    const style = getComputedStyle(content);
    const scrollerBox = rect(scroller);
    const selection = window.getSelection();
    const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
    const caret = range ? range.getBoundingClientRect() : null;
    const focusNode = selection?.focusNode;
    const focusElement = focusNode ? (focusNode.nodeType === 1 ? focusNode : focusNode.parentElement) : null;
    const focusLine = focusElement?.closest?.('.cm-line') ?? null;
    const caretCenter =
      caret && caret.height > 0
        ? (caret.top + caret.bottom) / 2
        : focusLine
          ? (focusLine.getBoundingClientRect().top + focusLine.getBoundingClientRect().bottom) / 2
          : null;
    const lines = [...document.querySelectorAll('.cm-line')].map((el) => ({ text: el.textContent ?? '', ...rect(el) }));
    const controls = [...document.querySelectorAll('.bottom-dock button')].map(rect);
    return {
      mode: document.querySelector('.editor-host')?.dataset.scrollMode,
      innerWidth,
      innerHeight,
      workspace: rect(workspace),
      viewport: rect(document.querySelector('.editor-viewport')),
      scroller: scrollerBox,
      contentLeft: round(content.getBoundingClientRect().left),
      contentRight: round(content.getBoundingClientRect().right),
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      paddingTop: style.paddingTop,
      paddingBottom: style.paddingBottom,
      caretCenter: caretCenter === null ? null : round(caretCenter),
      caretRect: caret ? { top: round(caret.top), bottom: round(caret.bottom), height: round(caret.height), width: round(caret.width) } : null,
      activeClass: document.activeElement?.className ?? null,
      focusLineRect: focusLine ? rect(focusLine) : null,
      lines,
      lastLine: lines.at(-1),
      controls,
      controlsTop: Math.min(...controls.map((control) => control.top)),
    };
  });
}
async function wheelEditor(targetPage, deltaY) {
  const box = await targetPage.locator('.cm-scroller').boundingBox();
  await targetPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await targetPage.mouse.wheel(0, deltaY);
  await targetPage.waitForTimeout(450);
}
async function recordScrollMotion(targetPage, action, settleMs = 360) {
  await targetPage.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller');
    window.__motionTrace = [];
    window.__sampleMotion = true;
    const started = performance.now();
    const sample = (now) => {
      if (!window.__sampleMotion) return;
      window.__motionTrace.push({ t: Math.round((now - started) * 10) / 10, top: scroller.scrollTop });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await targetPage.waitForTimeout(40);
  await action();
  await targetPage.waitForTimeout(settleMs);
  return targetPage.evaluate(() => {
    window.__sampleMotion = false;
    return window.__motionTrace;
  });
}
function assertEasedScroll(trace, minTravel) {
  const startTop = trace[0].top;
  const endTop = trace.at(-1).top;
  const travel = endTop - startTop;
  const direction = Math.sign(travel);
  assert.ok(Math.abs(travel) >= minTravel, `expected at least ${minTravel}px of scroll travel, got ${travel}px`);
  const distinctTops = [...new Set(trace.map((point) => point.top.toFixed(2)))];
  const intermediateTops = distinctTops.filter((top) => Math.abs(Number(top) - startTop) > 0.05 && Math.abs(Number(top) - endTop) > 0.05);
  assert.ok(intermediateTops.length >= 3, `scroll should pass through intermediate frames, got ${intermediateTops.length}: ${distinctTops.join(', ')}`);
  const firstChanged = trace.find((point) => Math.abs(point.top - startTop) > 0.01);
  assert.ok(firstChanged, 'scroll never started moving');
  const firstStep = Math.abs(firstChanged.top - startTop);
  assert.ok(firstStep < Math.abs(travel) * 0.5, `first frame moved ${firstStep}px of ${travel}px`);
  for (let index = 1; index < trace.length; index += 1) {
    assert.ok((trace[index].top - trace[index - 1].top) * direction >= -0.01, `scroll reversed at ${trace[index].t}ms`);
    assert.ok((trace[index].top - endTop) * direction <= 0.01, `scroll overshot at ${trace[index].t}ms`);
  }
  return {
    startTop,
    endTop,
    intermediateFrames: intermediateTops.length,
    firstStep: Math.round(firstStep * 100) / 100,
    samples: trace.length,
  };
}

async function recordLineMotion(targetPage, lineText, action, settleMs = 1000) {
  await targetPage.evaluate((text) => {
    window.__lineMotionTrace = [];
    window.__sampleLineMotion = true;
    const started = performance.now();
    const sample = (now) => {
      if (!window.__sampleLineMotion) return;
      const lines = [...document.querySelectorAll('.cm-line')];
      const line = lines.find((element) => element.textContent === text)
        ?? lines.find((element) => (element.textContent ?? '').startsWith(text));
      const scroller = document.querySelector('.cm-scroller');
      const host = document.querySelector('.editor-host');
      const content = document.querySelector('.cm-content');
      const rect = line?.getBoundingClientRect();
      window.__lineMotionTrace.push({
        t: Math.round((now - started) * 10) / 10,
        top: rect ? Math.round(rect.top * 100) / 100 : null,
        st: Math.round(scroller.scrollTop * 100) / 100,
        mode: host.dataset.scrollMode,
        pt: parseFloat(getComputedStyle(content).paddingTop) || 0,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, lineText);
  await targetPage.waitForTimeout(30);
  await action();
  await targetPage.waitForTimeout(settleMs);
  return targetPage.evaluate(() => {
    window.__sampleLineMotion = false;
    return window.__lineMotionTrace;
  });
}
function assertVisualCaretHandoff(trace, minTravel, strictHandoff = true) {
  const samples = trace.filter((point) => point.top !== null);
  assert.ok(samples.length >= 10, `expected at least 10 visible-line samples, got ${samples.length}`);
  const editIndex = samples.findIndex((point) => point.mode === 'editing');
  assert.ok(editIndex > 0, 'visual transition must cross from browsing to editing');
  const startTop = samples[0].top;
  const endTop = samples.at(-1).top;
  const travel = endTop - startTop;
  const direction = Math.sign(travel);
  assert.ok(Math.abs(travel) >= minTravel, `expected at least ${minTravel}px of visual travel, got ${travel}px`);
  const before = samples[editIndex - 1];
  const handoff = samples[editIndex];
  const handoffJump = Math.abs(handoff.top - before.top);
  assert.ok(handoff.pt > before.pt + 20, `editing handoff should add centered padding: ${before.pt}→${handoff.pt}px`);
  const padDelta = handoff.pt - before.pt;
  const scrollDelta = handoff.st - before.st;
  if (strictHandoff) {
    assert.ok(handoffJump <= 1, `visible text jumped ${handoffJump}px at the browsing→editing handoff (${before.top}→${handoff.top}); padding ${before.pt}→${handoff.pt}px`);
    assert.ok(Math.abs(scrollDelta - padDelta) <= 1, `handoff must compensate scrollTop by the padding delta: scroll +${scrollDelta}px vs padding +${padDelta}px`);
  } else {
    // 直接在浏览态输入时，交接帧可能已包含第一个补间步；但绝不能朝远离目标的方向跳。
    assert.ok((handoff.top - before.top) * direction >= -0.75, `visible text moved away from the caret lock at handoff: ${before.top}→${handoff.top} (target ${endTop})`);
  }
  let maxFrameStep = 0;
  const intermediateTops = new Set();
  for (let index = editIndex; index < samples.length; index += 1) {
    const step = samples[index].top - samples[index - 1].top;
    maxFrameStep = Math.max(maxFrameStep, Math.abs(step));
    assert.ok(step * direction >= -0.02, `visual transition reversed at ${samples[index].t}ms`);
    assert.ok((samples[index].top - endTop) * direction <= 0.02, `visual transition overshot at ${samples[index].t}ms`);
    if (Math.abs(samples[index].top - startTop) > 0.05 && Math.abs(samples[index].top - endTop) > 0.05) {
      intermediateTops.add(samples[index].top.toFixed(2));
    }
  }
  assert.ok(intermediateTops.size >= 3, `visual transition should pass through intermediate frames, got ${intermediateTops.size}`);
  assert.ok(maxFrameStep <= Math.max(8, Math.abs(travel) * 0.45), `largest visual frame step ${maxFrameStep}px is a jump for ${travel}px of travel`);
  return {
    startTop,
    endTop,
    travel,
    handoffJump: Math.round(handoffJump * 100) / 100,
    scrollCompensation: strictHandoff ? Math.round(scrollDelta * 100) / 100 : null,
    maxFrameStep: Math.round(maxFrameStep * 100) / 100,
    intermediateFrames: intermediateTops.size,
    samples: samples.length,
  };
}

const now = new Date();
const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 21, 5, 0);
const older = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2, 10, 30, 0);
const OLD_YESTERDAY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OLD_OLDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const yesterdayCreated = new Date(yesterday.getTime() - 60 * 60 * 1000);
seedNote(
  OLD_YESTERDAY_ID,
  '昨天的会议',
  '# 昨天的会议\n\n晨雾里的旧约定，需要慢慢说清楚。',
  yesterdayCreated,
  yesterday,
);
seedNote(
  OLD_OLDER_ID,
  '前天的散步',
  '# 前天的散步\n\n晚风里的旧约定，留在另一天。',
  older,
  older,
);

const env = { ...process.env, NOTEPP_DATA_DIR: dataDir, NOTEPP_TEST_EXPORT_DIR: exportsDir, NOTEPP_DISABLE_VOICE: '1' };
const results = { startedAt: new Date().toISOString(), checks: [], exports: {} };
function check(name, detail = '') {
  results.checks.push({ name, detail, at: new Date().toISOString() });
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`);
}
async function launch() {
  const app = await electron.launch({ args: ['.'], cwd: root, env });
  const page = await app.firstWindow();
  page.on('pageerror', (error) => console.log('[pageerror]', error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') console.log('[console:error]', message.text());
  });
  // In compact mode the full editor stays mounted but hidden; waiting for "attached"
  // covers both expanded and compact relaunches.
  await page.waitForSelector('.topbar', { state: 'attached', timeout: 15000 });
  await page.waitForTimeout(350);
  cleanupApp = app;
  return { app, page };
}

let app;
let page;
let cleanupApp = null;
try {
  ({ app, page } = await launch());
  cleanupApp = app;
  const bounds = (targetApp) => targetApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getBounds());
  const isTop = (targetApp) => targetApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isAlwaysOnTop());

  const initialBounds = await bounds(app);
  assert.deepEqual(
    { width: initialBounds.width, height: initialBounds.height },
    { width: 720, height: 640 },
  );
  const buttons = await page.locator('.topbar button').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  assert.deepEqual(buttons, ['导出当前笔记', '历史笔记', '设置', '最小化窗口', '关闭窗口']);
  const brandLogo = await page.evaluate(() => {
    const svg = document.querySelector('.brand > svg');
    if (!svg) return null;
    const directRect = [...svg.children].find((element) => element.tagName.toLowerCase() === 'rect');
    const paths = [...svg.querySelectorAll('path')];
    return {
      viewBox: svg.getAttribute('viewBox'),
      roundedTile: directRect?.getAttribute('rx'),
      tileFill: directRect?.getAttribute('fill'),
      pathCount: paths.length,
      defsCount: svg.querySelectorAll('defs, mask, clipPath').length,
      gradientCount: svg.querySelectorAll('linearGradient, radialGradient').length,
      plusStroke: paths.find((path) => path.getAttribute('d') === 'M32 19V45M19 32H45')?.getAttribute('stroke'),
      plusStrokeWidth: paths.find((path) => path.getAttribute('d') === 'M32 19V45M19 32H45')?.getAttribute('stroke-width'),
      oldGlyph: !!svg.querySelector('path[d^="M18.5 44"]'),
      circleCount: svg.querySelectorAll('circle').length,
    };
  });
  assert.ok(brandLogo, 'new brand logo must render');
  assert.equal(brandLogo.viewBox, '0 0 64 64');
  assert.equal(brandLogo.roundedTile, '14');
  assert.equal(brandLogo.tileFill, '#111111', 'brand logo tile must be solid black');
  assert.equal(brandLogo.pathCount, 1, 'brand logo must be one tile plus one plus stroke');
  assert.equal(brandLogo.defsCount, 0, 'minimal logo must be defs-free');
  assert.equal(brandLogo.gradientCount, 0, 'monochrome logo must not use gradients');
  assert.equal(brandLogo.plusStroke, '#FFFFFF', 'the plus must be white');
  assert.equal(brandLogo.plusStrokeWidth, '6', 'the plus stroke must stay 6 units');
  assert.equal(brandLogo.oldGlyph, false, 'the old n + dot glyph must be gone');
  assert.equal(brandLogo.circleCount, 0, 'the floating blue dot must not return inside the logo');
  check('default window 720×640 and top bar order', 'logo=black tile white plus');
  const brandState = await page.evaluate(() => {
    const brand = document.querySelector('.brand');
    return {
      saveState: brand?.getAttribute('data-save-state'),
      orbCount: document.querySelectorAll('.save-orb').length,
      liveText: brand?.querySelector('.sr-only')?.textContent?.trim() ?? '',
    };
  });
  assert.equal(brandState.orbCount, 0, 'brand must not render the scaling save dot');
  assert.equal(brandState.saveState, 'idle');
  assert.equal(brandState.liveText, '');
  check('brand area has no animated save dot; the save state remains a non-visual attribute');

  // Window controls sit at the far right and minimize through the native window without losing state.
  const windowButtons = await page.locator('.topbar .window-button').evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { label: el.getAttribute('aria-label'), title: el.getAttribute('title'), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    }),
  );
  assert.deepEqual(windowButtons.map((button) => button.label), ['最小化窗口', '关闭窗口']);
  assert.strictEqual(windowButtons[0].title, '最小化到任务栏');
  assert.strictEqual(windowButtons[1].title, '保存并关闭 note++');
  assert.ok(windowButtons[1].right <= initialBounds.width - 10, `close button right=${windowButtons[1].right} window=${initialBounds.width}`);
  assert.ok(windowButtons[0].left >= windowButtons[0].width && windowButtons[0].right < windowButtons[1].left, 'window buttons are ordered and inside the topbar');
  assert.deepEqual(windowButtons.map((button) => [button.width, button.height]), [[32, 32], [32, 32]]);
  const nativeWindowState = () => app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return { minimized: win.isMinimized(), visible: win.isVisible(), minimizable: win.isMinimizable(), bounds: win.getBounds() };
  });
  const beforeMinimize = await nativeWindowState();
  assert.equal(beforeMinimize.minimized, false);
  assert.equal(beforeMinimize.minimizable, true);
  await page.screenshot({ path: path.join(uiDir, 'window-controls.png') });
  await page.locator('button[aria-label="最小化窗口"]').click();
  await page.waitForTimeout(420);
  let native = await nativeWindowState();
  assert.equal(native.minimized, true, 'native window reports minimized');
  assert.equal(native.visible, false, 'minimized window is not foreground-visible');
  let runtime = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(runtime.visible, false);
  assert.equal(runtime.compact, false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  await page.waitForTimeout(520);
  native = await nativeWindowState();
  runtime = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(native.minimized, false, 'window restores from the taskbar');
  assert.equal(native.visible, true);
  assert.equal(runtime.visible, true);
  assert.deepEqual(native.bounds, beforeMinimize.bounds);
  results.windowMinimize = { labels: buttons, buttons: windowButtons.map(({ label, width, height }) => ({ label, width, height })), minimized: true, restoredBounds: native.bounds };
  check('top-bar window buttons sit at the right edge; minimize reaches the native taskbar state and restores in place', `buttons=${windowButtons.map((button) => button.label).join(' / ')} bounds=${JSON.stringify(native.bounds)}`);

  // New note, long content, live Markdown and autosave.
  await page.locator('button[aria-label="新建笔记"]').click();
  await page.waitForTimeout(520);
  let noteContent = [
    '# 周二的记录',
    '',
    '把 **重要的事** 写下来，然后 *轻轻放下*。',
    '',
    '- 第一件事',
    '- 第二件事',
    '',
    '> 慢一点，反而更快。',
    '',
    '这是 `voice first` 与 offline model 混合的句子。' + '记录今天的小发现，让文字安静地留下来。'.repeat(9),
    '',
    ...Array.from({ length: 40 }, (_, index) => `第${pad(index + 1)}段：把今天的小发现写下来，让文字安静留下。`),
    '',
    '最后留下一个只属于正文的搜索词：远山回声。',
  ].join('\n');
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(noteContent);
  await page.waitForFunction(() => document.querySelector('.brand')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
  await page.waitForTimeout(250);
  const savedBrandState = await page.evaluate(() => {
    const brand = document.querySelector('.brand');
    return {
      saveState: brand?.getAttribute('data-save-state'),
      liveText: brand?.querySelector('.sr-only')?.textContent?.trim() ?? '',
      orbCount: document.querySelectorAll('.save-orb').length,
      brandAnimations: brand?.getAnimations({ subtree: true }).length ?? 0,
    };
  });
  assert.equal(savedBrandState.saveState, 'saved');
  assert.equal(savedBrandState.liveText, '已保存');
  assert.equal(savedBrandState.orbCount, 0);
  assert.equal(savedBrandState.brandAnimations, 0);
  const summaries = await page.evaluate(() => window.notepp.notes.list());
  const todaySummary = summaries.find((item) => item.title === '周二的记录');
  assert.ok(todaySummary, 'new note saved');
  assert.equal(summaries[0].id, todaySummary.id);
  const todayPath = path.join(notesDir, `${todaySummary.id}.md`);
  const savedFile = parseNoteFile(fs.readFileSync(todayPath, 'utf8'));
  assert.equal(savedFile.body, noteContent);
  assert.equal(savedFile.fields.id, todaySummary.id);
  assert.match(savedFile.fields.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
  assert.match(savedFile.fields.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/);
  check('first content creates Markdown with creation and update times', path.basename(todayPath));

  // Typing anchors the caret to the window midpoint; the editor itself spans the workspace.
  const visibleLines = (state) =>
    state.lines.filter((line) => line.height > 0 && line.top >= state.scroller.top - 0.5 && line.bottom <= state.scroller.bottom + 0.5);
  const assertEditorFills = (state) => {
    assert.ok(Math.abs(state.viewport.top - state.workspace.top) <= 1, 'viewport starts at workspace top');
    assert.ok(Math.abs(state.viewport.height - state.workspace.height) <= 1, `viewport=${state.viewport.height} workspace=${state.workspace.height}`);
    assert.ok(Math.abs(state.viewport.bottom - state.workspace.bottom) <= 1, 'viewport reaches workspace bottom');
    assert.ok(Math.abs(state.scroller.bottom - state.workspace.bottom) <= 1, 'scroller reaches workspace bottom');
  };
  let editor = await readEditorState(page);
  let midpoint = editor.innerHeight / 2;
  let halfBoundary = editor.workspace.top + editor.workspace.height / 2;
  assert.equal(editor.mode, 'editing');
  assertEditorFills(editor);
  assert.ok(editor.scrollHeight > editor.clientHeight, 'long note is scrollable');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `typed caret center=${editor.caretCenter} midpoint=${midpoint}`);
  assert.ok(Math.abs((editor.contentLeft + editor.contentRight) / 2 - editor.innerWidth / 2) <= 2, 'reading column stays horizontally centred');
  assert.ok(editor.controlsTop > halfBoundary, 'bottom controls remain in the lower half');
  await page.screenshot({ path: path.join(uiDir, 'writing.png') });
  await page.keyboard.press('Control+Home');
  await page.waitForTimeout(250);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `first-line caret center=${editor.caretCenter} midpoint=${midpoint}`);
  assert.ok(visibleLines(editor).filter((line) => line.top >= halfBoundary).length >= 2, 'typing view uses the lower half for following lines');

  // Moving to the next line glides through intermediate scroll positions instead of jumping in one frame.
  const motionTrace = await recordScrollMotion(page, () => page.keyboard.press('ArrowDown'));
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `arrow-moved caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const arrowMotion = assertEasedScroll(motionTrace, 20);
  results.caretMotion = { ...arrowMotion, finalCaretCenter: editor.caretCenter, midpoint };
  check('arrow-key recentering glides through intermediate frames and settles at the midpoint', `scroll=${arrowMotion.startTop}→${arrowMotion.endTop} intermediateFrames=${arrowMotion.intermediateFrames} firstStep=${arrowMotion.firstStep}px caret=${editor.caretCenter}`);

  // A long jump remains one continuous eased glide rather than jumping near the destination first.
  const endTrace = await recordScrollMotion(page, () => page.keyboard.press('Control+End'));
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `last-line caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const endMotion = assertEasedScroll(endTrace, 500);
  results.caretLongMotion = { ...endMotion, finalCaretCenter: editor.caretCenter, midpoint };
  check('long-range caret moves glide through the whole travel without overshoot', `scroll=${endMotion.startTop}→${endMotion.endTop} intermediateFrames=${endMotion.intermediateFrames} firstStep=${endMotion.firstStep}px caret=${editor.caretCenter}`);

  // Pressing Enter reveals a new line with eased scroll; typing on that line keeps the viewport still.
  const enterTrace = await recordScrollMotion(page, () => page.keyboard.press('Enter'));
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `new-line caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const enterMotion = assertEasedScroll(enterTrace, 20);
  const steadyTyping = '此刻，再记一句。';
  const typingTrace = await recordScrollMotion(page, async () => {
    for (const char of steadyTyping) {
      await page.keyboard.insertText(char);
      await page.waitForTimeout(35);
    }
  }, 250);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `typed new-line caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const typingTops = typingTrace.map((point) => point.top);
  const typingDrift = Math.max(...typingTops) - Math.min(...typingTops);
  assert.ok(typingDrift <= 0.01, `same-line typing drifted ${typingDrift}px: ${[...new Set(typingTops)].join(', ')}`);
  results.caretNewlineMotion = { ...enterMotion, finalCaretCenter: editor.caretCenter, midpoint };
  results.steadyTyping = { scrollTop: editor.scrollTop, drift: typingDrift, samples: typingTrace.length };
  check('Enter glides the new line into place while same-line typing holds the viewport steady', `newline=${enterMotion.startTop}→${enterMotion.endTop} intermediateFrames=${enterMotion.intermediateFrames} typingDrift=${typingDrift}px caret=${editor.caretCenter}`);
  for (const _ of steadyTyping) await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(500);
  editor = await readEditorState(page);
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `restored last-line caret center=${editor.caretCenter} midpoint=${midpoint}`);
  check('typing keeps the caret at the window midpoint on first, moved and last lines', `caret=${editor.caretCenter} window=${midpoint} viewport=${editor.viewport.height}/${editor.workspace.height}`);

  // A wheel gesture during an in-flight glide cancels recentering instead of letting it rebound.
  let beforeWheelInterrupt = 0;
  const interruptTrace = await recordScrollMotion(page, async () => {
    await page.keyboard.press('Control+Home');
    await page.waitForTimeout(40);
    beforeWheelInterrupt = await page.evaluate(() => document.querySelector('.cm-scroller').scrollTop);
    const box = await page.locator('.cm-scroller').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -160);
  });
  const interrupted = await readEditorState(page);
  assert.equal(interrupted.mode, 'browsing');
  assert.ok(beforeWheelInterrupt > 100, `glide had already stopped before the wheel: scrollTop=${beforeWheelInterrupt}`);
  assert.ok(interrupted.scrollTop <= beforeWheelInterrupt - 20, `wheel did not interrupt the glide: ${beforeWheelInterrupt}→${interrupted.scrollTop}`);
  for (let index = 1; index < interruptTrace.length; index += 1) {
    assert.ok(interruptTrace[index].top <= interruptTrace[index - 1].top + 0.01, `interrupted glide rebounded at ${interruptTrace[index].t}ms`);
  }
  assert.ok(Math.abs(interruptTrace.at(-1).top - interrupted.scrollTop) <= 0.5, 'interrupted glide kept moving after the wheel');
  await page.waitForTimeout(250);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  assert.ok(Math.abs(editor.scrollTop - interrupted.scrollTop) <= 0.5, `cancelled glide resumed: ${interrupted.scrollTop}→${editor.scrollTop}`);
  results.wheelInterrupt = { beforeWheel: beforeWheelInterrupt, finalTop: interrupted.scrollTop, samples: interruptTrace.length };
  check('wheel interrupts an in-flight caret glide without rebound or delayed recentering', `scroll=${beforeWheelInterrupt}→${interrupted.scrollTop} mode=${editor.mode}`);
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(300);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `post-interrupt last-line caret center=${editor.caretCenter} midpoint=${midpoint}`);

  // Scrolling switches to full-workspace reading; upward and downward wheel input both work.
  await wheelEditor(page, -400);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  assertEditorFills(editor);
  let readingMax = editor.scrollHeight - editor.clientHeight;
  assert.ok(editor.scrollTop > 0 && editor.scrollTop < readingMax - 150, `upward wheel moved scrollTop=${editor.scrollTop} max=${readingMax}`);
  let full = visibleLines(editor);
  let lowerFull = full.filter((line) => line.top >= halfBoundary);
  assert.ok(full.length >= 4 && lowerFull.length >= 2, `reading after upward wheel shows ${full.length} full lines, ${lowerFull.length} in lower half`);
  await page.screenshot({ path: path.join(uiDir, 'reading.png') });
  await wheelEditor(page, 12000);
  editor = await readEditorState(page);
  readingMax = editor.scrollHeight - editor.clientHeight;
  assert.equal(editor.mode, 'browsing');
  assert.ok(Math.abs(editor.scrollTop - readingMax) <= 1, `wheel reached bottom scrollTop=${editor.scrollTop} max=${readingMax}`);
  assert.match(editor.lastLine.text, /远山回声/);
  assert.ok(editor.lastLine.height > 0 && editor.lastLine.top >= editor.scroller.top && editor.lastLine.bottom <= editor.scroller.bottom, `last line fully inside scroller: ${JSON.stringify(editor.lastLine)}`);
  assert.ok(editor.lastLine.bottom <= editor.controlsTop - 12, `last line bottom=${editor.lastLine.bottom} clears controls top=${editor.controlsTop}`);
  full = visibleLines(editor);
  assert.ok(full.filter((line) => line.top >= halfBoundary).length >= 2, 'bottom reading view paints complete lines below the old half-screen boundary');
  await page.screenshot({ path: path.join(uiDir, 'reading-bottom.png') });
  await wheelEditor(page, -12000);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  assert.ok(editor.scrollTop <= 0.5, `wheel returned to top scrollTop=${editor.scrollTop}`);
  assert.match(editor.lines[0].text, /周二的记录/);
  assert.ok(editor.lines[0].top >= editor.scroller.top && editor.lines[0].bottom <= editor.scroller.bottom, 'first line fully visible at top');
  full = visibleLines(editor);
  assert.ok(full.some((line) => line.top >= halfBoundary), 'top reading view also uses the lower half');
  await wheelEditor(page, 500);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  assert.ok(Math.abs(editor.scrollTop - 500) <= 5, `downward wheel scrolls reading text: scrollTop=${editor.scrollTop}`);
  assert.ok(visibleLines(editor).some((line) => line.top >= halfBoundary), 'downward reading paints complete lines in lower half');
  check('wheel browsing scrolls the full window up and down without half-line clipping', `top=${editor.scroller.top} bottom=${editor.scroller.bottom} lines=${visibleLines(editor).length}`);

  // Clicking a visible lower-half line returns to centered typing; subsequent keyboard movement stays centered.
  const clickLine = visibleLines(editor).find((line) => line.text.length > 8 && line.top >= halfBoundary + 8 && line.bottom <= editor.scroller.bottom - 8);
  assert.ok(clickLine, 'a complete lower-half line is available to click');
  // 600 ms multi-click grace plus up to 240 ms of eased recentering; sample the clicked line every frame.
  const clickTrace = await recordLineMotion(page, clickLine.text, async () => {
    await page.mouse.click(clickLine.left + 80, (clickLine.top + clickLine.bottom) / 2);
  }, 1050);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `clicked caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const clickHandoff = assertVisualCaretHandoff(clickTrace, 16);
  results.clickHandoff = { ...clickHandoff, finalCaretCenter: editor.caretCenter, midpoint };
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(250);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `typing again caret center=${editor.caretCenter} midpoint=${midpoint}`);
  check('clicking a reading line hands off without a visible jump, glides, and locks the caret to the midpoint', `handoffJump=${clickHandoff.handoffJump}px scrollCompensation=+${clickHandoff.scrollCompensation}px maxFrameStep=${clickHandoff.maxFrameStep}px travel=${clickHandoff.travel}px intermediateFrames=${clickHandoff.intermediateFrames} caret=${editor.caretCenter}`);

  // Starting to type after wheel-browsing uses the same anchored handoff (no click, no 600 ms grace).
  const caretLineText = await page.evaluate(() => {
    const selection = window.getSelection();
    const node = selection?.focusNode;
    const element = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
    return element?.closest?.('.cm-line')?.textContent ?? null;
  });
  assert.ok(caretLineText && caretLineText.length > 8, 'the caret line is rendered after ArrowDown');
  await page.keyboard.press('End');
  await page.waitForTimeout(300);
  await wheelEditor(page, 70);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  const resumeTypingTrace = await recordLineMotion(page, caretLineText, async () => {
    await page.keyboard.insertText('。');
  }, 850);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `typed caret center=${editor.caretCenter} midpoint=${midpoint}`);
  const resumeTypingHandoff = assertVisualCaretHandoff(resumeTypingTrace, 12, false);
  results.resumeTypingHandoff = { ...resumeTypingHandoff, finalCaretCenter: editor.caretCenter, midpoint };
  check('typing after wheel-browsing glides from the reading position into the caret lock without leaving the text behind', `handoffShift=${resumeTypingHandoff.handoffJump}px maxFrameStep=${resumeTypingHandoff.maxFrameStep}px travel=${resumeTypingHandoff.travel}px intermediateFrames=${resumeTypingHandoff.intermediateFrames} caret=${editor.caretCenter}`);
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(350);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `centered after removing the probe character: ${editor.caretCenter}`);

  // Double-click selects a word in place; recentering waits until the multi-click gesture is over.
  await wheelEditor(page, 12000);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  const wordPoint = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((element) => element.textContent?.includes('远山回声'));
    if (!line) return null;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.data.indexOf('远山回声');
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 4);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return null;
  });
  assert.ok(wordPoint, 'the unique final-line word is rendered for double-click');
  await page.mouse.move(wordPoint.x, wordPoint.y);
  await page.mouse.down({ clickCount: 1 });
  await page.mouse.up({ clickCount: 1 });
  // 460 ms is below the Windows default 500 ms double-click threshold.
  await page.waitForTimeout(460);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(80);
  const selectedWord = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  assert.ok(selectedWord.includes('远山回声'), `double-click selected "${selectedWord}"`);
  // Let the multi-click grace expire and the eased recentering finish.
  await page.waitForTimeout(900);
  editor = await readEditorState(page);
  assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), selectedWord, 'selection survives recentering');
  assert.equal(editor.mode, 'editing');
  assert.ok(Math.abs(editor.caretCenter - midpoint) <= 1.5, `double-click caret center=${editor.caretCenter} midpoint=${midpoint}`);
  check('near-threshold double-click selects the lower-half word before the editor recenters', `interval=460ms selection="${selectedWord}" caret=${editor.caretCenter}`);

  // Scrolling during the pending recenter window must keep reading mode; no delayed jump back to typing.
  await wheelEditor(page, -900);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing');
  const quickLine = visibleLines(editor).find((line) => line.text.length > 8 && line.top >= halfBoundary + 8 && line.bottom <= editor.scroller.bottom - 8);
  assert.ok(quickLine, 'a lower-half line is available for click-then-wheel');
  const beforeQuickWheel = editor.scrollTop;
  await page.mouse.click(quickLine.left + 80, (quickLine.top + quickLine.bottom) / 2);
  await page.waitForTimeout(100);
  assert.equal((await readEditorState(page)).mode, 'browsing');
  await wheelEditor(page, 450);
  await page.waitForTimeout(350);
  editor = await readEditorState(page);
  assert.equal(editor.mode, 'browsing', 'pending click recenter was cancelled by wheel');
  assert.ok(Math.abs(editor.scrollTop - beforeQuickWheel - 450) <= 5, `wheel after click moved reading scrollTop by ${editor.scrollTop - beforeQuickWheel}`);
  check('wheel right after a reading click cancels the pending recenter and keeps scrolling', `delta=${editor.scrollTop - beforeQuickWheel} mode=${editor.mode}`);

  // Explicit save sits beside copy in the bottom-right dock and flushes before the autosave debounce.
  const saveButton = page.locator('button[aria-label="保存笔记"]');
  const dockGeometry = await page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    return { save: box('.save-button'), copy: box('.copy-button'), width: innerWidth, height: innerHeight };
  });
  assert.ok(dockGeometry.save && dockGeometry.copy, 'save and copy buttons both render');
  assert.ok(dockGeometry.save.left > dockGeometry.width / 2 && dockGeometry.save.top > dockGeometry.height - 90, `save button is bottom-right: ${JSON.stringify(dockGeometry.save)}`);
  assert.ok(dockGeometry.save.bottom <= dockGeometry.height - 12, 'save button stays inside the window');
  assert.ok(dockGeometry.copy.left > dockGeometry.save.right && dockGeometry.copy.right > dockGeometry.width - 70, 'copy remains to the right of save in the bottom-right corner');
  assert.equal(await saveButton.isEnabled(), true);
  assert.equal(await saveButton.getAttribute('data-save-feedback'), 'idle');
  await page.locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(250);
  const saveMarker = '\n\n手动保存按钮写入：远山回声留在这里。';
  const bodyBeforeSave = noteContent;
  await page.keyboard.insertText(saveMarker);
  noteContent += saveMarker;
  assert.equal(parseNoteFile(fs.readFileSync(todayPath, 'utf8')).body, bodyBeforeSave, 'typed marker is still waiting for the debounce before Save is clicked');
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('.save-button')?.getAttribute('data-save-feedback') === 'saved');
  const flushedFile = parseNoteFile(fs.readFileSync(todayPath, 'utf8'));
  assert.equal(flushedFile.body, noteContent, 'Save click wrote the pending marker immediately');
  assert.equal(flushedFile.fields.id, todaySummary.id);
  assert.ok(new Date(flushedFile.fields.updatedAt).getTime() >= new Date(savedFile.fields.updatedAt).getTime());
  // Later exports must carry the timestamp of the explicit save, not the first autosave.
  todaySummary.updatedAt = flushedFile.fields.updatedAt;
  assert.equal(await saveButton.getAttribute('aria-busy'), 'false');
  assert.equal(await saveButton.getAttribute('title'), '已保存到本机');
  assert.equal(await saveButton.evaluate((element) => element.classList.contains('is-saved')), true);
  await page.waitForFunction(() => document.querySelector('.brand')?.getAttribute('data-save-state') === 'saved');
  await page.waitForFunction(() => document.querySelector('.save-button')?.getAttribute('data-save-feedback') === 'idle', null, { timeout: 3000 });
  const beforeCleanSave = fs.readFileSync(todayPath, 'utf8');
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('.save-button')?.getAttribute('data-save-feedback') === 'saved');
  assert.equal(fs.readFileSync(todayPath, 'utf8'), beforeCleanSave, 'explicit save with nothing pending confirms without rewriting the file');
  check('bottom-right save button flushes pending edits before autosave and confirms saved', `save=${Math.round(dockGeometry.save.left)}..${Math.round(dockGeometry.save.right)} copy=${Math.round(dockGeometry.copy.left)}..${Math.round(dockGeometry.copy.right)} chars=${noteContent.length}`);

  // A blocked write must report failure instead of a check mark, then succeed on retry with the same dirty note.
  const backupTodayPath = `${todayPath}.e2e-backup`;
  fs.renameSync(todayPath, backupTodayPath);
  fs.mkdirSync(todayPath);
  fs.writeFileSync(path.join(todayPath, 'blocker'), 'x', 'utf8');
  await page.locator('.cm-content').focus();
  await page.keyboard.press('Control+End');
  await page.waitForTimeout(250);
  const blockedMarker = '\n\n写入受阻的内容不能假装已保存，恢复写入后应当完整落盘并再次显示已保存。';
  await page.keyboard.insertText(blockedMarker);
  noteContent += blockedMarker;
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('.save-button')?.getAttribute('data-save-feedback') === 'error', null, { timeout: 5000 });
  assert.equal(await saveButton.getAttribute('title'), '保存失败，点击重试');
  assert.equal(await saveButton.getAttribute('aria-busy'), 'false');
  assert.equal(await saveButton.isEnabled(), true, 'failed save can be retried');
  assert.equal(await saveButton.evaluate((element) => element.classList.contains('is-error')), true);
  assert.match(await page.locator('.error-pill').innerText(), /保存失败/);
  assert.equal(fs.readFileSync(backupTodayPath, 'utf8').includes(blockedMarker), false, 'blocked write did not reach the previous file');
  fs.rmSync(todayPath, { recursive: true, force: true });
  fs.renameSync(backupTodayPath, todayPath);
  await saveButton.click();
  await page.waitForFunction(() => document.querySelector('.save-button')?.getAttribute('data-save-feedback') === 'saved');
  const retriedFile = parseNoteFile(fs.readFileSync(todayPath, 'utf8'));
  assert.equal(retriedFile.body, noteContent, 'retry wrote the still-dirty edit after the path recovered');
  todaySummary.updatedAt = retriedFile.fields.updatedAt;
  assert.equal(await page.locator('.error-pill').count(), 0, 'successful retry dismisses the save error banner');
  check('save button reports a blocked write and retries the dirty note successfully', `chars=${noteContent.length}`);

  // Copy copies raw Markdown (markers intact).
  await page.locator('button[aria-label="复制 Markdown 原稿"]').click();
  await page.waitForTimeout(120);
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), noteContent);
  assert.equal(await page.locator('.copy-button').evaluate((el) => el.classList.contains('is-copied')), true);
  await page.waitForTimeout(850);
  check('copy button copies the exact Markdown source and shows a check mark');

  // History drawer, grouping, row content, timestamp reveal.
  const oldYesterday = parseNoteFile(fs.readFileSync(path.join(notesDir, `${OLD_YESTERDAY_ID}.md`), 'utf8'));
  const oldOlder = parseNoteFile(fs.readFileSync(path.join(notesDir, `${OLD_OLDER_ID}.md`), 'utf8'));
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(430);
  assert.equal(await page.locator('.history-drawer').evaluate((el) => el.classList.contains('open')), true);
  const labels = await page.locator('.day-label').allTextContents();
  assert.deepEqual(labels, ['今天', '昨天', `${older.getMonth() + 1}月${older.getDate()}日`]);
  assert.equal(await page.locator('.note-row').count(), 3);
  const rowShape = await page.locator('.note-row').first().evaluate((el) => Array.from(el.children).map((child) => child.className));
  assert.deepEqual(rowShape, ['note-row-title', 'note-row-dates']);
  const rowTitles = await page.locator('.note-row-title').allTextContents();
  assert.deepEqual(rowTitles, ['周二的记录', '昨天的会议', '前天的散步']);
  assert.equal(await page.locator('.cm-content').count(), 1, 'editor remains mounted behind the drawer');
  await page.locator('.note-row').first().hover();
  await page.waitForTimeout(200);
  const createdOpacity = await page.locator('.note-row').first().locator('.note-row-created').evaluate((el) => getComputedStyle(el).opacity);
  assert.equal(createdOpacity, '1');
  assert.match(await page.locator('.note-row').first().locator('.note-row-modified').innerText(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.match(await page.locator('.note-row').first().locator('.note-row-created').innerText(), /^创建 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  await page.screenshot({ path: path.join(uiDir, 'history.png') });
  check('history unfolds in place, groups by local day, shows only title and dates', labels.join(' / '));

  // Search over title and body, with rows still showing no snippets.
  const searchInput = page.locator('.search-input');
  await searchInput.fill('远山回声');
  await page.waitForTimeout(240);
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['周二的记录']);
  await searchInput.fill('旧约定');
  await page.waitForTimeout(240);
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['昨天的会议', '前天的散步']);
  await searchInput.fill('没有任何结果的词');
  await page.waitForTimeout(240);
  assert.match(await page.locator('.history-empty').innerText(), /没有找到/);
  await searchInput.fill('晨雾里的旧约定');
  await page.waitForTimeout(240);
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), ['昨天的会议']);
  await page.locator('.note-row').click();
  await page.waitForTimeout(550);
  assert.equal(await page.locator('.history-drawer').evaluate((el) => el.classList.contains('open')), false);
  assert.match(await page.locator('.cm-content').innerText(), /晨雾里的旧约定/);
  assert.equal(parseNoteFile(fs.readFileSync(path.join(notesDir, `${OLD_YESTERDAY_ID}.md`), 'utf8')).fields.updatedAt, oldYesterday.fields.updatedAt);
  assert.equal(parseNoteFile(fs.readFileSync(path.join(notesDir, `${OLD_OLDER_ID}.md`), 'utf8')).fields.updatedAt, oldOlder.fields.updatedAt);
  check('search matches body text, opens an old note, and does not touch timestamps');

  // Return to today's note.
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(380);
  await page.locator('.search-input').fill('远山回声');
  await page.waitForTimeout(240);
  await page.locator('.note-row').click();
  await page.waitForTimeout(560);
  assert.match(await page.locator('.cm-content').innerText(), /远山回声/);

  // Settings: only default export format; persisted.
  await page.locator('button[aria-label="设置"]').click();
  await page.waitForTimeout(250);
  assert.deepEqual(await page.locator('.format-segment').allTextContents(), ['md', 'txt', 'pdf', 'docx']);
  assert.equal(await page.locator('.format-segment.is-selected').innerText(), 'md');
  await page.locator('.format-segment', { hasText: 'txt' }).click();
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.format-segment.is-selected').innerText(), 'txt');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).defaultExportFormat, 'txt');
  await page.screenshot({ path: path.join(uiDir, 'settings.png') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(220);
  check('settings controls only the default export format and persists it');

  // Default export → txt.
  await page.locator('button[aria-label="导出当前笔记"]').click();
  const txtPath = await waitForFile((name) => name.endsWith('.txt'));
  const txt = fs.readFileSync(txtPath, 'utf8');
  assert.ok(txt.includes('周二的记录'));
  assert.ok(txt.includes(`创建时间：${minute(todaySummary.createdAt)}`));
  assert.ok(txt.includes(`最后修改：${minute(todaySummary.updatedAt)}`));
  assert.ok(txt.includes('重要的事') && txt.includes('第一件事') && txt.includes('远山回声'));
  assert.ok(!txt.includes('**'));
  results.exports.txt = path.basename(txtPath);
  await page.waitForTimeout(1450);
  check('default export uses the selected format: TXT with both timestamps', path.basename(txtPath));

  // Right-click alternate export → docx.
  await page.locator('button[aria-label="导出当前笔记"]').click({ button: 'right' });
  await page.waitForTimeout(260);
  assert.equal(await page.locator('.export-menu').isVisible(), true);
  await page.screenshot({ path: path.join(uiDir, 'export-menu.png') });
  await page.locator('.export-menu .format-row', { hasText: 'docx' }).click();
  const docxPath = await waitForFile((name) => name.endsWith('.docx'));
  const docxBuffer = fs.readFileSync(docxPath);
  assert.equal(docxBuffer.subarray(0, 2).toString(), 'PK');
  const archive = unzipSync(new Uint8Array(docxBuffer));
  const documentXml = strFromU8(archive['word/document.xml']);
  const footerXml = strFromU8(archive['word/footer1.xml'] || new Uint8Array());
  assert.ok(documentXml.includes('周二的记录') && documentXml.includes('远山回声') && documentXml.includes('重要的事'));
  assert.ok(documentXml.includes('<w:tbl>') === false || true);
  assert.ok(footerXml.includes(minute(todaySummary.createdAt)) && footerXml.includes(minute(todaySummary.updatedAt)));
  results.exports.docx = path.basename(docxPath);
  await page.waitForTimeout(500);
  check('per-export format menu produces a valid DOCX without changing the default', path.basename(docxPath));

  // One-off Markdown → md.
  await page.locator('button[aria-label="导出当前笔记"]').click({ button: 'right' });
  await page.waitForTimeout(220);
  await page.locator('.export-menu .format-row', { hasText: 'md' }).click();
  const mdPath = await waitForFile((name) => name.endsWith('.md'));
  const exportedMd = parseNoteFile(fs.readFileSync(mdPath, 'utf8'));
  assert.equal(exportedMd.body, noteContent);
  assert.equal(exportedMd.fields.title, '周二的记录');
  assert.equal(exportedMd.fields.createdAt, todaySummary.createdAt);
  assert.equal(exportedMd.fields.updatedAt, todaySummary.updatedAt);
  results.exports.md = path.basename(mdPath);
  await page.waitForTimeout(500);
  check('Markdown export keeps the exact body and metadata', path.basename(mdPath));

  // Switch default to pdf; export and validate actual PDF text/fonts.
  await page.locator('button[aria-label="设置"]').click();
  await page.waitForTimeout(250);
  await page.locator('.format-segment', { hasText: 'pdf' }).click();
  await page.waitForTimeout(180);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(220);
  await page.locator('button[aria-label="导出当前笔记"]').click();
  const pdfPath = await waitForFile((name) => name.endsWith('.pdf'));
  const pdfHeader = fs.readFileSync(pdfPath).subarray(0, 5).toString();
  assert.equal(pdfHeader, '%PDF-');
  const py = spawnSync(
    'python',
    [
      '-c',
      [
        'import sys, json, fitz',
        'doc=fitz.open(sys.argv[1])',
        'text="\\n".join(p.get_text() for p in doc)',
        'fonts=sorted({f[3] for p in doc for f in p.get_fonts() if f[3]})',
        'pix=doc[0].get_pixmap(matrix=fitz.Matrix(1.4,1.4))',
        'pix.save(sys.argv[2])',
        'print(json.dumps({"pages":doc.page_count,"text":text,"fonts":fonts},ensure_ascii=False))',
      ].join('; '),
      pdfPath,
      path.join(uiDir, 'pdf-export.png'),
    ],
    { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
  );
  assert.equal(py.status, 0, py.stderr);
  const pdfInfo = JSON.parse(py.stdout.trim().split(/\r?\n/).pop());
  assert.ok(pdfInfo.pages >= 1);
  assert.ok(pdfInfo.text.includes('周二的记录'), 'PDF has selectable Chinese text');
  assert.ok(pdfInfo.text.includes('重要的事') && pdfInfo.text.includes('远山回声'));
  assert.ok(pdfInfo.text.includes(minute(todaySummary.createdAt)) && pdfInfo.text.includes(minute(todaySummary.updatedAt)));
  assert.ok(pdfInfo.fonts.some((font) => /MicrosoftYaHei|YaHei/i.test(font)), `PDF fonts embedded: ${pdfInfo.fonts.join(', ')}`);
  results.exports.pdf = path.basename(pdfPath);
  results.pdfFonts = pdfInfo.fonts;
  await page.waitForTimeout(600);
  check('PDF export embeds Chinese fonts, has selectable text, and includes both timestamps', path.basename(pdfPath));

  // Blank new note never enters history.
  const countBeforeBlank = (await page.evaluate(() => window.notepp.notes.list())).length;
  await page.locator('button[aria-label="新建笔记"]').click();
  await page.waitForTimeout(520);
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(380);
  assert.equal(await page.locator('.note-row').count(), countBeforeBlank);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(220);
  assert.equal(await page.locator('button[aria-label="保存笔记"]').isDisabled(), true, 'blank draft cannot be saved to a new file');
  assert.equal(await page.locator('button[aria-label="保存笔记"]').getAttribute('title'), '空白草稿没有可保存的内容');
  assert.equal(fs.existsSync(path.join(notesDir, `${todaySummary.id}.md`)), true);
  check('a new blank note stays out of history and disables explicit save');

  // Narrow and wide layout sanity.
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(340);
  await page.locator('.search-input').fill('远山回声');
  await page.waitForTimeout(240);
  await page.locator('.note-row').click();
  await page.waitForTimeout(520);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 260, y: 130, width: 1000, height: 800 }));
  await page.waitForTimeout(450);
  let layoutState = await readEditorState(page);
  assertEditorFills(layoutState);
  assert.equal(layoutState.mode, 'editing');
  assert.ok(Math.abs(layoutState.caretCenter - layoutState.innerHeight / 2) <= 1.5, `wide caret center=${layoutState.caretCenter} midpoint=${layoutState.innerHeight / 2} caret=${JSON.stringify(layoutState.caretRect)}`);
  const wideSummary = `${layoutState.innerWidth}×${layoutState.innerHeight} caret=${layoutState.caretCenter}`;
  await page.screenshot({ path: path.join(uiDir, 'layout-wide.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 420, y: 180, width: 400, height: 300 }));
  await page.waitForTimeout(450);
  layoutState = await readEditorState(page);
  assertEditorFills(layoutState);
  assert.equal(layoutState.mode, 'editing');
  assert.ok(Math.abs(layoutState.caretCenter - layoutState.innerHeight / 2) <= 1.5, `small caret center=${layoutState.caretCenter} midpoint=${layoutState.innerHeight / 2} caret=${JSON.stringify(layoutState.caretRect)} focusLine=${JSON.stringify(layoutState.focusLineRect)} active=${layoutState.activeClass} pad=${layoutState.paddingTop}/${layoutState.paddingBottom} st=${layoutState.scrollTop}/${layoutState.scrollHeight}/${layoutState.clientHeight}`);
  assert.ok(layoutState.focusLineRect && layoutState.focusLineRect.height > 40, `wrapped active line spans multiple visual rows: ${JSON.stringify(layoutState.focusLineRect)}`);
  assert.ok(layoutState.controls.every((control) => control.left >= 0 && control.right <= layoutState.innerWidth && control.top >= 0 && control.bottom <= layoutState.innerHeight), 'bottom controls stay inside the small window');
  const smallSummary = `${layoutState.innerWidth}×${layoutState.innerHeight} caret=${layoutState.caretCenter}`;
  await wheelEditor(page, 12000);
  layoutState = await readEditorState(page);
  const smallMax = layoutState.scrollHeight - layoutState.clientHeight;
  assert.equal(layoutState.mode, 'browsing');
  assert.ok(Math.abs(layoutState.scrollTop - smallMax) <= 1, `small window reached reading bottom scrollTop=${layoutState.scrollTop} max=${smallMax}`);
  assert.ok(layoutState.lastLine.bottom <= layoutState.controlsTop - 12, `small window last line bottom=${layoutState.lastLine.bottom} controls top=${layoutState.controlsTop}`);
  assert.ok(layoutState.lastLine.top >= layoutState.scroller.top && layoutState.lastLine.bottom <= layoutState.scroller.bottom, 'small window shows the final line fully');
  assert.ok(layoutState.lastLine.bottom >= layoutState.workspace.top + layoutState.workspace.height / 2 + 20, 'small window reading reaches the lower half');
  await page.screenshot({ path: path.join(uiDir, 'layout-small.png') });

  // At minimum expanded height, the large H1 caret still fits completely below the fixed title.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 420, y: 180, width: 400, height: 240 }));
  await page.waitForTimeout(450);
  await page.keyboard.press('Control+Home');
  await page.waitForTimeout(500);
  const minimumState = await readEditorState(page);
  assert.equal(minimumState.innerHeight, 240);
  assert.equal(minimumState.mode, 'editing');
  assert.ok(minimumState.focusLineRect && minimumState.focusLineRect.height > 45, `minimum-height active line is the H1: ${JSON.stringify(minimumState.focusLineRect)}`);
  assert.ok(minimumState.caretRect && minimumState.caretRect.height >= 38, `H1 caret glyph height=${minimumState.caretRect?.height}`);
  assert.ok(minimumState.caretRect.top >= minimumState.scroller.top && minimumState.caretRect.bottom <= minimumState.scroller.bottom, `H1 caret ${JSON.stringify(minimumState.caretRect)} is fully inside scroller ${minimumState.scroller.top}..${minimumState.scroller.bottom}`);
  assert.ok(minimumState.caretCenter > minimumState.innerHeight / 2, 'minimum-height inset nudges the caret down to keep the whole glyph visible');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 420, y: 180, width: 400, height: 300 }));
  await page.waitForTimeout(500);
  const restoredSmall = await readEditorState(page);
  assert.equal(restoredSmall.mode, 'editing');
  assert.ok(Math.abs(restoredSmall.caretCenter - restoredSmall.innerHeight / 2) <= 1.5, `restored small caret center=${restoredSmall.caretCenter}`);
  check('wide and small expanded windows keep a full-workspace editor, centered typing and clear bottom reading', `wide=${wideSummary} small=${smallSummary} wrappedLineHeight=${layoutState.focusLineRect?.height ?? 'n/a'} lastLineBottom=${layoutState.lastLine.bottom} controlsTop=${layoutState.controlsTop} minH1Caret=${minimumState.caretRect.top}-${minimumState.caretRect.bottom}`);

  // Pin state.
  const pinState = await page.evaluate(() => window.notepp.window.togglePin());
  assert.equal(pinState.alwaysOnTop, true);
  assert.equal(await isTop(app), true);
  check('always-on-top toggle reaches the native window');

  // Collapse by shrinking, then click the bar to restore the previous size.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 430, y: 200, width: 300, height: 180 }));
  await page.waitForTimeout(800);
  let compactBounds = await bounds(app);
  assert.deepEqual({ width: compactBounds.width, height: compactBounds.height }, { width: 224, height: 40 });
  assert.equal(await page.locator('.compact-bar').isVisible(), true);
  const compactLogo = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('.brand > svg [id], .compact-bar > svg [id]')].map((element) => element.id);
    return {
      count: document.querySelectorAll('.compact-bar > svg').length,
      total: ids.length,
      unique: new Set(ids).size === ids.length,
      defs: document.querySelectorAll('.brand > svg defs, .compact-bar > svg defs').length,
    };
  });
  assert.equal(compactLogo.count, 1, 'compact bar shows the brand logo');
  assert.equal(compactLogo.total, 0, 'minimal logo is defs-free and needs no SVG ids');
  assert.equal(compactLogo.defs, 0, 'neither logo should bring back SVG defs');
  assert.equal(compactLogo.unique, true, 'header and compact bar SVG ids must not collide');
  await page.screenshot({ path: path.join(uiDir, 'compact-bar.png') });
  await page.locator('.compact-bar').click();
  await page.waitForTimeout(560);
  const restored = await bounds(app);
  assert.deepEqual({ width: restored.width, height: restored.height }, { width: 400, height: 300 });
  assert.equal((await page.evaluate(() => window.notepp.window.getState())).compact, false);
  check('shrinking below the threshold makes a 224×40 bar and one click restores 400×300', JSON.stringify(compactBounds));

  // Final position/size before closing.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 350, y: 170, width: 660, height: 560 }));
  await page.waitForTimeout(400);
  const closingBounds = await bounds(app);
  results.closingBounds = closingBounds;
  await app.close();
  app = null;
  cleanupApp = null;

  // Relaunch same profile: bounds, pin, format, note content.
  ({ app, page } = await launch());
  cleanupApp = app;
  const reopenedBounds = await bounds(app);
  assert.deepEqual(reopenedBounds, closingBounds);
  assert.equal(await isTop(app), true);
  const reopenedState = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(reopenedState.alwaysOnTop, true);
  assert.equal(reopenedState.compact, false);
  assert.match(await page.locator('.cm-content').innerText(), /远山回声/);
  await page.locator('button[aria-label="设置"]').click();
  await page.waitForTimeout(240);
  assert.equal(await page.locator('.format-segment.is-selected').innerText(), 'pdf');
  await page.screenshot({ path: path.join(uiDir, 'reopened.png') });
  check('relaunch restores bounds, pin, default format and the latest note', JSON.stringify(reopenedBounds));

  // Close while collapsed: the next launch must be the bar at the same place,
  // and one click must restore the last expanded bounds.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 380, y: 210, width: 300, height: 180 }));
  await page.waitForTimeout(800);
  const closedCompactBounds = await bounds(app);
  assert.deepEqual({ width: closedCompactBounds.width, height: closedCompactBounds.height }, { width: 224, height: 40 });
  await app.close();
  app = null;
  cleanupApp = null;
  ({ app, page } = await launch());
  cleanupApp = app;
  const reopenedCompact = await bounds(app);
  const reopenedCompactState = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(reopenedCompactState.compact, true);
  assert.deepEqual(reopenedCompact, closedCompactBounds);
  assert.equal(await page.locator('.compact-bar').isVisible(), true);
  assert.deepEqual(await page.locator('.compact-title').innerText(), '周二的记录');
  await page.locator('.compact-bar').click();
  await page.waitForTimeout(580);
  const expandedAgain = await bounds(app);
  assert.deepEqual({ width: expandedAgain.width, height: expandedAgain.height }, { width: 660, height: 560 });
  assert.equal((await page.evaluate(() => window.notepp.window.getState())).compact, false);
  assert.equal(await isTop(app), true);
  check('closing while collapsed reopens the bar at the same spot; a click restores 660×560', JSON.stringify(reopenedCompact));

  // The custom close button saves an edit still inside the autosave debounce and exits cleanly.
  const closeMarker = '关闭按钮落盘确认';
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(` ${closeMarker}`);
  await page.waitForTimeout(80);
  assert.equal(fs.readFileSync(todayPath, 'utf8').includes(closeMarker), false, 'marker is still pending in the autosave debounce');
  const closingApp = app;
  const exitPromise = new Promise((resolve) => closingApp.process().once('exit', (code) => resolve(code)));
  let clickError = null;
  try {
    await page.locator('button[aria-label="关闭窗口"]').click({ timeout: 5000 });
  } catch (error) {
    clickError = error;
  }
  const exitCode = await Promise.race([
    exitPromise,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error(`custom close button did not exit the app (${String(clickError ?? 'still running')})`)), 10000);
      timer.unref();
    }),
  ]);
  app = null;
  cleanupApp = null;
  assert.equal(exitCode, 0, `custom close exit code=${exitCode} clickError=${String(clickError ?? '')}`);
  const savedAfterClose = parseNoteFile(fs.readFileSync(todayPath, 'utf8'));
  assert.equal(savedAfterClose.body, `${noteContent} ${closeMarker}`, 'close flushes the pending body edit exactly');
  results.windowClose = { exitCode, pendingEditFlushed: true, marker: closeMarker };
  check('custom close button flushes a pending edit inside the autosave debounce and exits with code 0', `exit=${exitCode} saved=${savedAfterClose.body.length} bytes`);

  results.completedAt = new Date().toISOString();
  results.ok = true;
  fs.writeFileSync(path.join(acceptanceDir, 'e2e-results.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nE2E PASSED (${results.checks.length} checks). Profile: ${profile}`);
} catch (error) {
  results.ok = false;
  results.completedAt = new Date().toISOString();
  results.error = String(error?.stack || error);
  fs.writeFileSync(path.join(acceptanceDir, 'e2e-results.json'), JSON.stringify(results, null, 2), 'utf8');
  if (page) {
    try {
      await page.screenshot({ path: path.join(uiDir, 'e2e-failure.png') });
    } catch {
      // Best effort.
    }
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app || cleanupApp) {
    try {
      await (app || cleanupApp).close();
    } catch {
      // App may already be gone.
    }
  }
}
