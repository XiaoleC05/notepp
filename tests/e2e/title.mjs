import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-title-e2e-'));
const dataDir = path.join(profile, 'data');
const notesDir = path.join(dataDir, 'notes');
const exportsDir = path.join(profile, 'exports');
const uiDir = path.join(root, 'artifacts', 'ui');
const acceptanceDir = path.join(root, 'artifacts', 'acceptance');
fs.mkdirSync(notesDir, { recursive: true });
fs.mkdirSync(exportsDir, { recursive: true });
fs.mkdirSync(uiDir, { recursive: true });
fs.mkdirSync(acceptanceDir, { recursive: true });

function parseNote(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) throw new Error('missing frontmatter');
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const item = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (item) fields[item[1]] = JSON.parse(item[2]);
  }
  return { fields, body: match[2].replace(/^\n/, '') };
}
async function waitForFile(predicate, timeout = 12000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const files = fs.readdirSync(exportsDir);
    const match = files.find(predicate);
    if (match) return path.join(exportsDir, match);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for export');
}
const env = { ...process.env, NOTEPP_DATA_DIR: dataDir, NOTEPP_TEST_EXPORT_DIR: exportsDir, NOTEPP_DISABLE_VOICE: '1' };
const installedExecutable = process.env.NOTEPP_TITLE_EXE ? path.resolve(process.env.NOTEPP_TITLE_EXE) : null;
const resultName = installedExecutable ? 'title-e2e-installed-results.json' : 'title-e2e-results.json';
const results = { startedAt: new Date().toISOString(), checks: [] };
let app = null;
let page = null;
function check(name, detail = '') {
  results.checks.push({ name, detail });
  console.log('PASS ' + name + (detail ? ' — ' + detail : ''));
}
async function launch() {
  const launched = installedExecutable
    ? await electron.launch({ executablePath: installedExecutable, args: [], cwd: path.dirname(installedExecutable), env })
    : await electron.launch({ args: ['.'], cwd: root, env });
  const first = await launched.firstWindow();
  first.on('pageerror', (error) => console.log('[pageerror]', error.message));
  await first.waitForSelector('.topbar', { state: 'attached', timeout: 15000 });
  await first.waitForSelector('.title-input', { timeout: 15000 });
  await first.waitForTimeout(300);
  return { launched, first };
}
async function waitSaved(target) {
  await target.waitForFunction(() => document.querySelector('.save-orb')?.getAttribute('data-save-state') === 'saved', null, { timeout: 8000 });
  await target.waitForTimeout(180);
}
async function listNotes(target) {
  return target.evaluate(() => window.notepp.notes.list());
}

try {
  ({ launched: app, first: page } = await launch());
  const initialFocus = await page.evaluate(() => document.activeElement?.classList.contains('title-input'));
  assert.equal(initialFocus, true, 'blank profile focuses the title input');
  check('blank profile opens with focus on the title input');

  const firstTitle = '独立标题测试';
  await page.keyboard.insertText(firstTitle);
  await waitSaved(page);
  let notes = await listNotes(page);
  assert.equal(notes.length, 1);
  const noteA = notes[0];
  assert.equal(noteA.title, firstTitle);
  const noteAPath = path.join(notesDir, noteA.id + '.md');
  let saved = parseNote(fs.readFileSync(noteAPath, 'utf8'));
  assert.equal(saved.fields.title, firstTitle);
  assert.equal(saved.fields.titleExplicit, true);
  assert.equal(saved.body, '');
  check('typing only a title creates a saved note', noteA.id);

  await page.keyboard.press('Enter');
  await page.waitForTimeout(160);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('cm-content')), true);
  const body = '# 正文里的旧标题\n\n正文第一段。\n\n正文第二段。';
  await page.keyboard.insertText(body);
  await waitSaved(page);
  notes = await listNotes(page);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, firstTitle);
  assert.equal((await page.evaluate((id) => window.notepp.notes.get(id), noteA.id)).title, firstTitle);
  saved = parseNote(fs.readFileSync(noteAPath, 'utf8'));
  assert.equal(saved.body, body);
  assert.equal(saved.fields.title, firstTitle);
  check('Enter moves focus to the body; body edits keep the explicit title');
  await page.screenshot({ path: path.join(uiDir, 'title-input.png') });

  await page.locator('button[aria-label="历史笔记"]').click();
  await page.waitForTimeout(320);
  await page.locator('.search-input').fill('独立标题测试');
  await page.waitForTimeout(260);
  assert.deepEqual(await page.locator('.note-row-title').allTextContents(), [firstTitle]);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(260);
  check('search matches an explicit title absent from the body');

  await page.locator('.title-input').fill('');
  await waitSaved(page);
  notes = await listNotes(page);
  assert.equal(notes[0].title, '正文里的旧标题');
  saved = parseNote(fs.readFileSync(noteAPath, 'utf8'));
  assert.equal(saved.fields.title, '');
  assert.equal(saved.fields.titleExplicit, false);
  check('clearing the title falls back to the first body line');

  await page.locator('.title-input').fill('修改后的标题');
  await waitSaved(page);
  assert.equal((await listNotes(page))[0].title, '修改后的标题');
  await app.close();
  app = null;

  ({ launched: app, first: page } = await launch());
  assert.equal(await page.locator('.title-input').inputValue(), '修改后的标题');
  assert.equal(await page.locator('.title-input').getAttribute('placeholder'), '添加标题…');
  assert.match(await page.locator('.cm-content').innerText(), /正文里的旧标题/);
  check('relaunch restores the explicit title and the separate body');

  await page.locator('button[aria-label="新建笔记"]').click();
  await page.waitForTimeout(480);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('title-input')), true);
  await page.keyboard.insertText('只有标题');
  await waitSaved(page);
  notes = await listNotes(page);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].title, '只有标题');
  assert.equal(parseNote(fs.readFileSync(path.join(notesDir, notes[0].id + '.md'), 'utf8')).body, '');
  const exportHint = await page.locator('button[aria-label="导出当前笔记"]').getAttribute('title');
  assert.ok(!exportHint.includes('先写点什么'));
  await page.locator('button[aria-label="导出当前笔记"]').click();
  const mdPath = await waitForFile((name) => name.endsWith('.md'));
  const exported = parseNote(fs.readFileSync(mdPath, 'utf8'));
  assert.equal(exported.fields.title, '只有标题');
  assert.equal(exported.body, '');
  check('a title-only note is saved and exported with an empty body', path.basename(mdPath));
  results.ok = true;
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, resultName), JSON.stringify(results, null, 2), 'utf8');
  console.log('TITLE E2E PASSED (' + results.checks.length + ' checks). Profile: ' + profile);
} catch (error) {
  results.ok = false;
  results.error = String(error?.stack || error);
  results.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(acceptanceDir, resultName), JSON.stringify(results, null, 2), 'utf8');
  if (page) { try { await page.screenshot({ path: path.join(uiDir, 'title-e2e-failure.png') }); } catch {} }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) { try { await app.close(); } catch {} }
}
