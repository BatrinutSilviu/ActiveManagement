/* global process, console, setTimeout, fetch, WebSocket, URL, Buffer */
// Phone-width check for the `mobile` skill: opens pages in headless Chrome as a phone (390×844 and 360×740,
// touch, 2× pixels), reports anything wider than the screen, and saves a screenshot of each page.
//
//   node .claude/skills/mobile/check.mjs <base url> <output dir> <path> [<path> …] [--cookie name=value] [--click "Button text"]
//
// --click (repeatable) clicks the first button/tab with that exact text on every page before the screenshot
// (to open a tab, a form or a collapsed section). Screenshots go to <output dir>/<width>-<path>.png.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => { const out = []; for (let i = args.indexOf(name); i !== -1; i = args.indexOf(name)) { out.push(args[i + 1]); args.splice(i, 2); } return out; };
const [cookie] = opt('--cookie');
const clicks = opt('--click');
const [base, outDir, ...paths] = args;
if (!base || !outDir || !paths.length) { console.error('usage: check.mjs <base url> <output dir> <path>… [--cookie name=value] [--click text]'); process.exit(1); }
mkdirSync(outDir, { recursive: true });

const chromeBin = process.env.CHROME || '/usr/bin/google-chrome';
const profile = join(outDir, '.chrome-profile');
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(chromeBin, ['--headless=new', `--remote-debugging-port=${port}`, '--no-first-run', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 60 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(250); } }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Network.enable');
if (cookie) {
  const [name, ...v] = cookie.split('=');
  await send('Network.setCookie', { name, value: v.join('='), url: base });
}
let problems = 0;
for (const [width, height] of [[390, 844], [360, 740]]) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  for (const path of paths) {
    await send('Page.navigate', { url: new URL(path, base).href });
    await sleep(2500);
    for (const text of clicks) {
      await ev(`[...document.querySelectorAll('button,[role=tab],a')].find((x) => x.textContent.trim() === ${JSON.stringify(text)})?.click()`);
      await sleep(800);
    }
    // Wider than the screen: the page itself, or an element sticking out (wide tables inside a scrolling wrapper are fine).
    const r = await ev(`(() => {
      const w = document.documentElement.clientWidth;
      const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
      const out = [...document.querySelectorAll('body *')].filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && (b.right > w + 1 || b.left < -1) && !scrolls(el); });
      const small = [...document.querySelectorAll('button, a, input, select, [role=button]')].filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.height < 32 && getComputedStyle(el).display !== 'inline'; });
      const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 30) + '"';
      return { pageWidth: document.documentElement.scrollWidth, width: w, sticksOut: out.slice(0, 8).map(name), smallTapTargets: small.length, smallExamples: small.slice(0, 4).map(name) };
    })()`);
    const bad = r.pageWidth > r.width || r.sticksOut.length;
    if (bad) problems++;
    console.log(`${bad ? 'PROBLEM' : 'ok     '} ${width}px ${path}  page ${r.pageWidth}/${r.width}px${r.sticksOut.length ? `  sticks out: ${r.sticksOut.join(' | ')}` : ''}${r.smallTapTargets ? `  small tap targets: ${r.smallTapTargets} (${r.smallExamples.join(' | ')})` : ''}`);
    const fullHeight = Math.min(await ev('document.documentElement.scrollHeight'), 4000);
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: fullHeight, scale: 1 } });
    writeFileSync(join(outDir, `${width}-${path.replace(/[^\w-]+/g, '_') || 'home'}.png`), Buffer.from(shot.result.data, 'base64'));
  }
}
ws.close(); chrome.kill();
console.log(problems ? `${problems} page(s) with problems — look at the screenshots too` : 'No overflow found — still look at the screenshots');
