import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'notepp-os-input-'));
const helper = path.join(root, 'tests', 'e2e', 'os-input.ps1');
const result = { generatedAt: new Date().toISOString(), checks: [], ok: false };
const app = await electron.launch({
  args: ['.'],
  cwd: root,
  env: { ...process.env, NOTEPP_DATA_DIR: profile, NOTEPP_DISABLE_VOICE: '1' },
});
const page = await app.firstWindow();
await page.waitForSelector('.topbar');
await page.waitForTimeout(450);
const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
const osDrag = (sx, sy, ex, ey) => {
  const process = spawnSync('pwsh', ['-NoProfile', '-File', helper, '-StartX', String(sx), '-StartY', String(sy), '-EndX', String(ex), '-EndY', String(ey)], { encoding: 'utf8' });
  if (process.status !== 0) throw new Error(`OS input helper failed: ${process.stderr.slice(0, 800)}`);
};
function pass(name, detail) {
  result.checks.push({ name, ...detail });
  console.log(`PASS ${name}`, JSON.stringify(detail));
}
try {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setAlwaysOnTop(true);
    win.setBounds({ x: 450, y: 160, width: 720, height: 640 });
    win.focus();
  });
  await page.waitForTimeout(450);
  const initial = await bounds();

  const bringToFront = async () => {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setAlwaysOnTop(true);
      win.moveTop();
      win.focus();
    });
    await page.waitForTimeout(300);
  };

  // Real OS mouse down/move/up on the top bar.
  await bringToFront();
  osDrag(initial.x + 300, initial.y + 26, initial.x + 350, initial.y + 56);
  await page.waitForTimeout(450);
  const moved = await bounds();
  assert.deepEqual({ dx: moved.x - initial.x, dy: moved.y - initial.y }, { dx: 50, dy: 30 });
  pass('real OS pointer drags the window by exactly the cursor delta', { before: initial, after: moved });

  // Real OS mouse on the invisible right resize grip.
  await bringToFront();
  osDrag(moved.x + moved.width - 3, moved.y + Math.floor(moved.height / 2), moved.x + moved.width + 62, moved.y + Math.floor(moved.height / 2));
  await page.waitForTimeout(450);
  const wider = await bounds();
  assert.equal(wider.width - moved.width, 65);
  assert.equal(wider.height, moved.height);
  assert.equal(wider.x, moved.x);
  pass('real OS pointer resizes from the right edge', { before: moved, after: wider });

  // Real OS mouse on the bottom resize grip.
  await bringToFront();
  osDrag(wider.x + 300, wider.y + wider.height - 3, wider.x + 300, wider.y + wider.height + 42);
  await page.waitForTimeout(450);
  const taller = await bounds();
  assert.equal(taller.height - wider.height, 45);
  assert.equal(taller.width, wider.width);
  assert.equal(taller.y, wider.y);
  pass('real OS pointer resizes from the bottom edge', { before: wider, after: taller });

  // Pull the right edge far inward: on release the window must become the compact bar.
  const shrink = taller.width - 300;
  await bringToFront();
  osDrag(taller.x + taller.width - 3, taller.y + Math.floor(taller.height / 2), taller.x + taller.width - 3 - shrink, taller.y + Math.floor(taller.height / 2));
  await page.waitForTimeout(850);
  const compact = await bounds();
  const state = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(state.compact, true);
  assert.deepEqual({ width: compact.width, height: compact.height }, { width: 224, height: 40 });
  assert.equal(await page.locator('.compact-bar').isVisible(), true);
  await page.screenshot({ path: path.join(root, 'artifacts', 'ui', 'compact-bar.png') });
  pass('real OS inward resize collapses to the 224×40 bar on release', { before: taller, after: compact });

  // A click (no drag) on the bar restores the last expanded bounds.
  await page.locator('.compact-bar').click();
  await page.waitForTimeout(550);
  const restored = await bounds();
  const restoredState = await page.evaluate(() => window.notepp.window.getState());
  assert.equal(restoredState.compact, false);
  assert.deepEqual({ width: restored.width, height: restored.height }, { width: taller.width, height: taller.height });
  assert.ok(restored.x >= 0 && restored.y >= 0);
  pass('clicking the compact bar restores the last expanded size', { restored });

  result.ok = true;
  result.completedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, 'artifacts', 'acceptance', 'os-window.json'), JSON.stringify(result, null, 2), 'utf8');
  await app.close();
  console.log('OS WINDOW TEST PASSED');
} catch (error) {
  result.error = String(error?.stack || error);
  fs.writeFileSync(path.join(root, 'artifacts', 'acceptance', 'os-window.json'), JSON.stringify(result, null, 2), 'utf8');
  await app.close().catch(() => undefined);
  console.error(error);
  process.exitCode = 1;
}
