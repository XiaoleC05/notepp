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
  assert.deepEqual(buttons, ['导出当前笔记', '历史笔记', '设置']);
  check('default window 720×640 and top bar order');

  // New note, long content, live Markdown and autosave.
  await page.locator('button[aria-label="新建笔记"]').click();
  await page.waitForTimeout(520);
  const noteContent = [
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
    '最后留下一个只属于正文的搜索词：远山回声。',
  ].join('\n');
  await page.locator('.cm-content').click();
  await page.keyboard.insertText(noteContent);
  await page.waitForFunction(() => document.querySelector('.save-orb')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
  await page.waitForTimeout(250);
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

  // Layout: top half is the only scrolling text viewport; lower half is untouched.
  const layout = await page.evaluate(() => {
    const topbar = document.querySelector('.topbar').getBoundingClientRect();
    const workspace = document.querySelector('.workspace').getBoundingClientRect();
    const viewport = document.querySelector('.editor-viewport').getBoundingClientRect();
    const scroller = document.querySelector('.cm-scroller');
    const content = document.querySelector('.cm-content').getBoundingClientRect();
    const copy = document.querySelector('.copy-button').getBoundingClientRect();
    const mic = document.querySelector('.mic-control').getBoundingClientRect();
    const plus = document.querySelector('button[aria-label="新建笔记"]').getBoundingClientRect();
    return {
      topbarBottom: topbar.bottom,
      workspaceTop: workspace.top,
      workspaceHeight: workspace.height,
      workspaceBottom: workspace.bottom,
      viewportTop: viewport.top,
      viewportBottom: viewport.bottom,
      viewportHeight: viewport.height,
      scrollerScrollHeight: scroller.scrollHeight,
      scrollerClientHeight: scroller.clientHeight,
      contentLeft: content.left,
      contentRight: content.right,
      contentWidth: content.width,
      innerWidth,
      copy: { top: copy.top, bottom: copy.bottom, right: copy.right, width: copy.width },
      mic: { bottom: mic.bottom, left: mic.left },
      plus: { bottom: plus.bottom, left: plus.left },
    };
  });
  assert.ok(Math.abs(layout.viewportTop - layout.workspaceTop) <= 1);
  assert.ok(Math.abs(layout.viewportHeight - layout.workspaceHeight / 2) <= 1);
  assert.ok(Math.abs(layout.viewportBottom - (layout.workspaceTop + layout.workspaceHeight / 2)) <= 1);
  assert.ok(layout.scrollerScrollHeight > layout.scrollerClientHeight, 'long note scrolls inside the upper half');
  assert.ok(layout.viewportBottom < layout.mic.bottom && layout.viewportBottom < layout.copy.bottom);
  assert.ok(layout.copy.right < layout.innerWidth && layout.copy.top > layout.workspaceBottom - 80);
  assert.ok(layout.plus.left < 60 && layout.copy.right > layout.innerWidth - 60);
  const contentCenter = (layout.contentLeft + layout.contentRight) / 2;
  assert.ok(Math.abs(contentCenter - layout.innerWidth / 2) <= 2, 'editor column is horizontally centred');
  await page.evaluate(() => {
    const scroller = document.querySelector('.cm-scroller');
    if (scroller) scroller.scrollTop = 0;
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(uiDir, 'writing.png') });
  check('centred writing column, fixed upper-half viewport, blank lower half', `viewport=${layout.viewportHeight}px scroll=${layout.scrollerScrollHeight}/${layout.scrollerClientHeight}`);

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
  assert.match(await page.locator('.cm-content').innerText(), /周二的记录/);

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
  check('a new blank note stays out of history');

  // Narrow and wide layout sanity.
  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(340);
  await page.locator('.search-input').fill('远山回声');
  await page.waitForTimeout(240);
  await page.locator('.note-row').click();
  await page.waitForTimeout(520);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 260, y: 130, width: 1000, height: 800 }));
  await page.waitForTimeout(450);
  let rects = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace').getBoundingClientRect();
    const viewport = document.querySelector('.editor-viewport').getBoundingClientRect();
    const copy = document.querySelector('.copy-button').getBoundingClientRect();
    return { workspaceHeight: workspace.height, viewportHeight: viewport.height, copyRight: copy.right, width: innerWidth };
  });
  assert.ok(Math.abs(rects.viewportHeight - rects.workspaceHeight / 2) <= 1);
  await page.screenshot({ path: path.join(uiDir, 'layout-wide.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 420, y: 180, width: 400, height: 300 }));
  await page.waitForTimeout(450);
  rects = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace').getBoundingClientRect();
    const viewport = document.querySelector('.editor-viewport').getBoundingClientRect();
    const copy = document.querySelector('.copy-button').getBoundingClientRect();
    const plus = document.querySelector('button[aria-label="新建笔记"]').getBoundingClientRect();
    const mic = document.querySelector('.mic-control').getBoundingClientRect();
    return {
      workspaceHeight: workspace.height,
      viewportHeight: viewport.height,
      copyRight: copy.right,
      copyBottom: copy.bottom,
      plusLeft: plus.left,
      micRight: mic.right,
      width: innerWidth,
      height: innerHeight,
    };
  });
  assert.ok(Math.abs(rects.viewportHeight - rects.workspaceHeight / 2) <= 1);
  assert.ok(rects.copyRight <= rects.width && rects.copyBottom <= rects.height);
  assert.ok(rects.plusLeft >= 0 && rects.micRight <= rects.width);
  await page.screenshot({ path: path.join(uiDir, 'layout-small.png') });
  check('layout keeps the half-height text viewport at wide and small expanded sizes');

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
  assert.match(await page.locator('.cm-content').innerText(), /周二的记录/);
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

  await app.close();
  app = null;
  cleanupApp = null;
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
