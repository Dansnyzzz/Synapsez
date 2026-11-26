#!/usr/bin/env node
// Record the guide's clips from the app itself (owner, 2026-10-20; sharp and paced, 1.36.0).
//
//   npm run onboarding:record                           every scene, vi and en
//   npm run onboarding:record -- --scene=search --lang=vi
//
// FFMPEG must name a full ffmpeg build (one with libx264 and drawtext): Playwright's own
// only makes VP8 (scripts/clip-pacing.mjs). CLIP_DEBUG=1 prints each scene's moments, its
// camera and its paced segments, and keeps its frames.
//
// A clip is the real interface, never a drawing of it. The app runs here on a throwaway
// in-process database with one demo account, and headless Chrome plays each scene.
// Settings are operated for real: the mode menu opened, Automations and the Bot page
// visited. The conversations are drawn by the app's own renderer (`render.js`) from
// sample turns, so no model is called, nothing is spent, and a scene records the same
// every time. Their document is made by the real `create_file`; their chart and shop
// pages are generated pictures, since there is no cloud computer on the machine doing
// the recording.
//
// Sharp: Chrome draws at 2× (`--force-device-scale-factor=2`; measured, see
// clip-pacing.mjs) and every frame is kept as drawn. Readable: each scene names the box
// it is about, and the clip is that box (720×450 of a 1024×640 window, so 1440×900
// pixels), after a moment of the whole window to say where we are. Paced: each scene
// logs its key moments, which play at 1× with a beat either side, and everything between
// plays at 4× with a small "4×" mark in the corner. No caption, no date.
//
// Headless Chrome draws no pointer, so the scenes carry one of their own: it moves to
// what is about to be pressed and pulses as it is pressed. Each clip's still frame is a
// 2× screenshot of its box at the scene's best moment.
//
// Out: public/onboarding/{vi,en}/<scene>.mp4 and .jpg, the scenes named for what they
// show (SCENES below).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTURE_ARGS, CAPTURE_SCALE, startCapture, writeConcat, posterFrom, pacedSegments, encodePaced, findFfmpeg, ffmpegCan } from './clip-pacing.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'public', 'onboarding');
// The window the scenes play in, and the box each clip shows of it (CSS pixels, 16:10).
const SIZE = { width: 1024, height: 640 };
const BOX = { width: 720, height: 450 };

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const onlyLang = arg('lang') || null;

// Checked before anything starts, so a missing encoder is said at once, not after a scene.
const FFMPEG = findFfmpeg();
{
  const can = ffmpegCan(FFMPEG);
  if (!can.h264 || !can.filters || !can.drawtext) {
    console.error(`This ffmpeg (${FFMPEG}) cannot make the clips (${JSON.stringify(can)}). Set FFMPEG to a full ffmpeg build, one with libx264 and drawtext.`);
    process.exit(1);
  }
}

// ── the app, on a database of its own ────────────────────────────────
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ephapse-onb-data-'));
process.env.WORKSPACE = fs.mkdtempSync(path.join(os.tmpdir(), 'ephapse-onb-ws-'));
process.env.ENCRYPTION_KEY ||= 'onboarding-recording-key';
process.env.SESSION_SECRET ||= 'onboarding-recording-secret';
for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'VERCEL']) delete process.env[name];

const { initStore } = await import('../server/store/index.js');
await initStore();
const { createApp } = await import('../server/app.js');
const { executeTool } = await import('../server/tools/execute.js');
const { LEGAL } = await import('../server/legal.js');
const server = (await createApp()).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;

const registered = await fetch(`${base}/api/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  // Agreed as the sign-up tick agrees, so no "please agree" banner stands over the scenes.
  body: JSON.stringify({ email: 'lan@example.com', password: 'mot-mat-khau-du-dai', name: 'Lan', username: 'lan', consent: LEGAL.notice, terms: LEGAL.terms, usage: LEGAL.usage }),
});
if (registered.status !== 201) throw new Error(`could not make the demo account: ${await registered.text()}`);
const { user } = await registered.json();
const cookies = registered.headers.getSetCookie().map((line) => {
  const pair = line.split(';')[0];
  return { name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1) };
});
const cookie = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
const call = async (method, url, body) => {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
};

const { chromium } = await import('playwright-core');
let browser;
for (const options of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
  try {
    browser = await chromium.launch({ ...options, headless: true, args: CAPTURE_ARGS });
    break;
  } catch {
    /* the next one */
  }
}
if (!browser) throw new Error('No Chrome, Edge or bundled Chromium to record with.');

// ── the sample turns ─────────────────────────────────────────────────
const REVENUE = [412, 386, 455, 480, 512, 498, 540, 575, 562, 610, 688, 645];

const COPY = {
  vi: {
    task6: { title: 'Bản tin tin tức buổi sáng', prompt: 'Tìm 5 tin AI nổi bật hôm nay và tóm tắt mỗi tin trong 2 câu, kèm nguồn', when: 'weekdays 08:00' },
    ask1: 'Tìm 3 xu hướng thương mại điện tử nổi bật năm 2026 và viết thành báo cáo Word ngắn',
    results1: [
      ['Xu hướng thương mại điện tử 2026 — báo cáo ngành', 'https://example.com/bao-cao-tmdt-2026'],
      ['Mua sắm qua video ngắn tiếp tục tăng', 'https://example.org/video-commerce'],
      ['Thanh toán một chạm và ví điện tử', 'https://example.net/thanh-toan-2026'],
    ],
    answer1:
      'Mình tìm được 3 xu hướng chính: **mua sắm qua video ngắn** ([example.org](https://example.org/video-commerce)), ' +
      '**thanh toán một chạm** ([example.net](https://example.net/thanh-toan-2026)) và **trợ lý AI chăm sóc khách hàng** ([example.com](https://example.com/bao-cao-tmdt-2026)). ' +
      'Báo cáo Word ở ngay dưới — bấm để xem trước hoặc tải về.',
    doc: 'Bao cao xu huong TMDT 2026',
    docBody:
      '# Ba xu hướng thương mại điện tử 2026\n\n## 1. Mua sắm qua video ngắn\nNgười mua xem và đặt hàng ngay trong video.\n\n' +
      '## 2. Thanh toán một chạm\nVí điện tử và mã QR thay cho nhập thẻ.\n\n## 3. Trợ lý AI chăm sóc khách hàng\nTrả lời cả ngày, chuyển cho người thật khi cần.',
    ask4: 'Tạo dữ liệu bán hàng mẫu 12 tháng, vẽ biểu đồ doanh thu, rồi mở cửa hàng mẫu và thêm tai nghe Pulse Mini vào giỏ',
    title4: 'Tạo dữ liệu mẫu và vẽ biểu đồ doanh thu',
    python4:
      'import pandas as pd, matplotlib.pyplot as plt\n' +
      `df = pd.DataFrame({"thang": range(1, 13), "doanh_thu": [${REVENUE.join(', ')}]})\n` +
      'print("Tổng doanh thu:", df.doanh_thu.sum(), "triệu đồng")\n' +
      'print("Tháng cao nhất: T%d (%d triệu)" % (df.thang[df.doanh_thu.idxmax()], df.doanh_thu.max()))\n' +
      'df.plot.bar(x="thang", y="doanh_thu", title="Doanh thu theo tháng — 2026", legend=False)\nplt.show()',
    printed4: 'Tổng doanh thu: 6363 triệu đồng\nTháng cao nhất: T11 (688 triệu)',
    between4: 'Cả năm đạt **6.363 triệu đồng**, cao nhất vào **tháng 11** (688 triệu). Giờ mình mở cửa hàng mẫu trên trình duyệt của máy cloud.',
    after4: 'Xong — **Pulse Mini** (1.250.000₫) đã nằm trong giỏ hàng của cửa hàng mẫu.',
    chartTitle: 'Doanh thu theo tháng — 2026 (triệu đồng)',
    months: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'],
    shop: { name: 'Cửa hàng Mẫu', search: 'Tìm: tai nghe không dây', price: 'Giá', cart: 'Thêm vào giỏ', results: '3 kết quả', added: 'Đã thêm vào giỏ' },
    results6: [
      ['Mô hình AI mới lập kỷ lục về suy luận', 'https://example.com/ai-ky-luc'],
      ['AI giúp bác sĩ đọc phim X-quang', 'https://example.org/ai-y-te'],
      ['Quy định mới về dữ liệu huấn luyện AI', 'https://example.net/quy-dinh-ai'],
      ['Trợ lý viết code mã nguồn mở ra bản mới', 'https://example.com/tro-ly-code'],
      ['Doanh nghiệp nhỏ dùng AI chăm sóc khách hàng', 'https://example.org/ai-doanh-nghiep'],
    ],
    answer6:
      '**1. Mô hình AI mới lập kỷ lục về suy luận** — Một mô hình vượt các bài kiểm tra toán và lập trình. Nhà phát triển nói chi phí chạy giảm một nửa ([example.com](https://example.com/ai-ky-luc)).\n\n' +
      '**2. AI giúp bác sĩ đọc phim X-quang** — Bệnh viện thử AI đánh dấu vùng nghi ngờ. Bác sĩ vẫn là người kết luận ([example.org](https://example.org/ai-y-te)).\n\n' +
      '**3. Quy định mới về dữ liệu huấn luyện** — Nhà làm luật yêu cầu công khai nguồn dữ liệu. Quy định áp dụng từ năm sau ([example.net](https://example.net/quy-dinh-ai)).\n\n' +
      '**4. Trợ lý viết code mã nguồn mở ra bản mới** — Bản mới đọc được cả dự án lớn. Cộng đồng gửi hơn nghìn bản sửa ([example.com](https://example.com/tro-ly-code)).\n\n' +
      '**5. Doanh nghiệp nhỏ dùng AI chăm sóc khách hàng** — Nhiều cửa hàng trả lời tin nhắn bằng AI. Người thật xử lý ca khó ([example.org](https://example.org/ai-doanh-nghiep)).',
  },
  en: {
    task6: { title: 'Morning news digest', prompt: 'Find 5 notable AI stories today and summarise each in 2 sentences, with sources', when: 'weekdays 08:00' },
    ask1: 'Find 3 standout e-commerce trends for 2026 and write them up as a short Word report',
    results1: [
      ['E-commerce trends 2026 — industry report', 'https://example.com/ecommerce-2026'],
      ['Short-video shopping keeps growing', 'https://example.org/video-commerce'],
      ['One-tap payments and e-wallets', 'https://example.net/payments-2026'],
    ],
    answer1:
      'I found three main trends: **short-video shopping** ([example.org](https://example.org/video-commerce)), ' +
      '**one-tap payments** ([example.net](https://example.net/payments-2026)) and **AI customer assistants** ([example.com](https://example.com/ecommerce-2026)). ' +
      'The Word report is just below — press it to preview or download.',
    doc: 'Ecommerce trends 2026',
    docBody:
      '# Three e-commerce trends for 2026\n\n## 1. Short-video shopping\nBuyers watch and order inside the video.\n\n' +
      '## 2. One-tap payments\nE-wallets and QR codes instead of typing a card.\n\n## 3. AI customer assistants\nAnswers all day, a person when it matters.',
    ask4: 'Generate 12 months of sample sales data and chart the revenue, then open the demo shop and add the Pulse Mini earbuds to the cart',
    title4: 'Generating sample data and charting revenue',
    python4:
      'import pandas as pd, matplotlib.pyplot as plt\n' +
      `df = pd.DataFrame({"month": range(1, 13), "revenue": [${REVENUE.join(', ')}]})\n` +
      'print("Total revenue:", df.revenue.sum(), "million VND")\n' +
      'print("Best month: %d (%d million)" % (df.month[df.revenue.idxmax()], df.revenue.max()))\n' +
      'df.plot.bar(x="month", y="revenue", title="Revenue by month — 2026", legend=False)\nplt.show()',
    printed4: 'Total revenue: 6363 million VND\nBest month: 11 (688 million)',
    between4: "The year comes to **6,363 million VND**, best in **November** (688 million). Now I will open the demo shop in the cloud computer's browser.",
    after4: "Done — the **Pulse Mini** (1,250,000₫) is in the demo shop's cart.",
    chartTitle: 'Revenue by month — 2026 (million VND)',
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    shop: { name: 'Demo Shop', search: 'Search: wireless earbuds', price: 'Price', cart: 'Add to cart', results: '3 results', added: 'Added to cart' },
    results6: [
      ['A new AI model sets a reasoning record', 'https://example.com/ai-record'],
      ['AI helps doctors read X-rays', 'https://example.org/ai-health'],
      ['New rules on AI training data', 'https://example.net/ai-rules'],
      ['An open-source coding assistant ships a new version', 'https://example.com/code-assistant'],
      ['Small businesses answer customers with AI', 'https://example.org/ai-small-business'],
    ],
    answer6:
      '**1. A new AI model sets a reasoning record** — It beats the maths and coding benchmarks. Its makers say it costs half as much to run ([example.com](https://example.com/ai-record)).\n\n' +
      '**2. AI helps doctors read X-rays** — Hospitals are trialling AI that marks suspicious areas. Doctors still make the call ([example.org](https://example.org/ai-health)).\n\n' +
      '**3. New rules on training data** — Lawmakers want the sources of training data disclosed. The rules apply from next year ([example.net](https://example.net/ai-rules)).\n\n' +
      '**4. An open-source coding assistant ships a new version** — It now reads whole large projects. The community sent over a thousand fixes ([example.com](https://example.com/code-assistant)).\n\n' +
      '**5. Small businesses answer customers with AI** — Many shops reply to messages with AI. People handle the hard cases ([example.org](https://example.org/ai-small-business)).',
  },
};

// A search's result as `web_search` writes it: numbered titles, each address under its title.
const searchResult = (rows) => rows.map(([title, url], i) => `${i + 1}. ${title}\n   ${url}`).join('\n');

// What `sandbox_run` says after a Python cell that drew a figure (see `pythonReport`).
const pythonResult = (printed, figure) =>
  [
    '[Python: a new session — nothing from earlier calls is defined (the cloud computer had rested, or the session was reset). Load what you need again.]',
    `output:\n${printed}`,
    `Showed the user the figure in the conversation: ${figure.name} (id ${figure.id}).`,
    "(This account's own cloud computer: it keeps its files and installs between conversations. Full internet access; as_root: true for system packages. " +
      'The Python session keeps its variables while the computer is awake — about fifteen idle minutes.)',
  ].join('\n');

// ── pictures the scenes need ─────────────────────────────────────────
// The bar chart the sample cell draws, in matplotlib's default look. Drawn by
// Chrome rather than a bare canvas, whose fonts have no Vietnamese accents.
async function chart(lang) {
  const words = COPY[lang];
  const [w, h, left, right, top, bottom, max] = [1000, 620, 90, 960, 80, 550, 700];
  const span = (right - left) / REVENUE.length;
  const y = (v) => bottom - ((bottom - top) * v) / max;
  const ticks = Array.from({ length: max / 100 + 1 }, (_, i) => i * 100)
    .map((v) => `<line x1="${left - 5}" x2="${left}" y1="${y(v)}" y2="${y(v)}" stroke="#222"/><text x="${left - 10}" y="${y(v) + 5}" text-anchor="end">${v}</text>`)
    .join('');
  const bars = REVENUE.map((v, i) => {
    const x = left + i * span + span * 0.15;
    return `<rect x="${x}" y="${y(v)}" width="${span * 0.7}" height="${bottom - y(v)}" fill="#1f77b4"/><text x="${x + span * 0.35}" y="${bottom + 24}" text-anchor="middle">${words.months[i]}</text>`;
  }).join('');
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">
    <svg width="${w}" height="${h}" font-family="DejaVu Sans, Segoe UI, Arial, sans-serif" font-size="16" fill="#222">
      <text x="${w / 2}" y="44" text-anchor="middle" font-size="24">${words.chartTitle}</text>
      ${bars}${ticks}
      <rect x="${left}" y="${top}" width="${right - left}" height="${bottom - top}" fill="none" stroke="#222" stroke-width="1.2"/>
    </svg></body></html>`);
  const png = (await page.screenshot({ type: 'png' })).toString('base64');
  await page.close();
  return png;
}

// A page of the made-up shop the browser steps visit — a demo, never a real one.
async function shopShot(lang, added) {
  const words = COPY[lang].shop;
  const page = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 2 });
  const items = [
    ['Aero Buds', '890.000₫'],
    ['Pulse Mini', '1.250.000₫'],
    ['Echo Pro', '1.990.000₫'],
  ];
  await page.setContent(`<!doctype html><html><body style="margin:0;font-family:system-ui,sans-serif;background:#f5f6fa">
    <header style="background:#2b3a67;color:#fff;padding:18px 28px;font-size:22px;font-weight:700">${words.name} <span style="float:right;font-weight:400;font-size:16px">🛒 ${added ? 1 : 0}</span></header>
    <div style="padding:22px 28px">
      <div style="background:#fff;border:1px solid #d9dce5;border-radius:10px;padding:12px 16px;font-size:18px;color:#333">${words.search}</div>
      <p style="color:#666;margin:16px 0 8px">${words.results}</p>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px">
        ${items
          .map(([name, price], i) => {
            const done = added && i === 1;
            return `<div style="background:#fff;border:1px solid ${done ? '#7c5cff' : '#e2e5ee'};border-radius:12px;padding:14px">
              <div style="height:150px;border-radius:8px;background:linear-gradient(135deg,#dfe6ff,#f4e8ff)"></div>
              <div style="font-weight:700;margin:10px 0 4px">${name}</div><div style="color:#2b3a67">${words.price}: ${price}</div>
              <div style="margin-top:10px;background:${done ? '#7c5cff' : '#2b3a67'};color:#fff;text-align:center;border-radius:8px;padding:8px">${done ? `✓ ${words.added}` : words.cart}</div></div>`;
          })
          .join('')}
      </div></div></body></html>`);
  const shot = (await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
  await page.close();
  return shot;
}

async function upload(name, mime, data) {
  const { attachment } = await call('POST', '/api/attachments', { name, mime, data });
  return { id: attachment.id, name: attachment.name, mime: attachment.mime, kind: attachment.kind, bytes: attachment.bytes };
}

// ── the pointer ──────────────────────────────────────────────────────
const POINTER = `
#rec-cursor{position:fixed;inset:auto;left:0;top:0;width:26px;height:26px;margin:0;padding:0;border:0;background:none;overflow:visible;
  pointer-events:none;transform:translate(880px,260px);transition:transform .7s cubic-bezier(.3,.7,.2,1)}
#rec-cursor svg{display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.55))}
#rec-cursor.is-down::after{content:'';position:absolute;left:-15px;top:-15px;width:30px;height:30px;border-radius:50%;
  background:rgba(124,92,255,.45);animation:rec-pulse .5s ease-out forwards}
@keyframes rec-pulse{from{transform:scale(.4);opacity:1}to{transform:scale(1.6);opacity:0}}`;
const ARROW =
  '<svg width="22" height="26" viewBox="0 0 22 26"><path d="M2 2l17 12.5-7.6 1.3 4.4 8.2-3.4 1.7-4.4-8.3L2 22z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';

async function addPointer(page) {
  await page.addStyleTag({ content: POINTER });
  await page.evaluate((arrow) => {
    const c = document.createElement('div');
    c.id = 'rec-cursor';
    // A popover is in the top layer, so it can be raised above an open dialog.
    c.setAttribute('popover', 'manual');
    c.innerHTML = arrow;
    document.body.append(c);
    c.showPopover();
  }, ARROW);
}
// Back on top, after a dialog has opened above it.
const raise = (page) =>
  page.evaluate(() => {
    const c = document.getElementById('rec-cursor');
    c?.hidePopover();
    c?.showPopover();
  });

// ── what a scene logs: its moments and its camera ───────────────────
// `key` moments play at 1× (clip-pacing.mjs); the camera's boxes are CSS pixels of the
// window, and the clip is the box at 2×.
function recorder(page) {
  const rec = {
    t0: 0,
    end: 0,
    started: false,
    events: [],
    shots: [],
    box: { x: 0, y: 0, ...SIZE },
    now: () => Date.now() - rec.t0,
    mark(kind, extra = {}) {
      if (rec.started) rec.events.push({ t: rec.now(), kind, ...extra });
    },
    // Where the clip starts: a beat of the whole window, to say where we are.
    begin() {
      rec.t0 = Date.now();
      rec.started = true;
      rec.events.push({ t: 0, kind: 'key' });
      rec.shots.push({ t: 0, rect: { x: 0, y: 0, ...SIZE } });
    },
    // The box the clip is about from now: around an element (or a rectangle), kept inside
    // the window, its top, bottom or left edge `margin` in when aligned to one. A box of
    // the same size is eased to; the whole window is cut to.
    async zoom(target, { align = 'center', alignX = 'center', margin = 12, size = BOX } = {}) {
      let rect = { x: 0, y: 0, ...SIZE };
      if (target !== 'whole') {
        const b = typeof target === 'string' ? await page.locator(target).first().boundingBox() : target;
        if (!b) throw new Error(`nothing to zoom to: ${target}`);
        const y = align === 'bottom' ? b.y + b.height + margin - size.height : align === 'top' ? b.y - margin : b.y + b.height / 2 - size.height / 2;
        const x = alignX === 'left' ? b.x - margin : b.x + b.width / 2 - size.width / 2;
        const clamp = (n, hi) => Math.max(0, Math.min(hi, Math.round(n)));
        rect = { x: clamp(x, SIZE.width - size.width), y: clamp(y, SIZE.height - size.height), ...size };
      }
      rec.shots.push({ t: rec.started ? rec.now() : 0, rect });
      rec.box = rect;
    },
    // The poster: the box as it is now, taken from the frames once they are kept.
    still() {
      rec.poster = { t: Date.now(), box: rec.box };
    },
    finish() {
      rec.events.push({ t: rec.now(), kind: 'idle' });
      rec.end = Date.now();
    },
  };
  return rec;
}

async function pointAt(page, rec, selector, { wait = 750 } = {}) {
  const target = page.locator(selector).first();
  await target.scrollIntoViewIfNeeded().catch(() => {});
  const box = await target.boundingBox();
  if (!box) throw new Error(`nothing to point at: ${selector}`);
  rec.mark('move');
  await page.evaluate(
    ([x, y]) => {
      document.getElementById('rec-cursor').style.transform = `translate(${x}px, ${y}px)`;
    },
    [box.x + Math.min(box.width / 2, 60), box.y + box.height / 2],
  );
  await page.waitForTimeout(wait);
}
// Where a conversation is read: from under the top bar to the top of the box at the
// bottom, across the middle column. Its last lines are what the thread scrolls to.
const thread = (page) =>
  page.evaluate(() => {
    const main = document.getElementById('main').getBoundingClientRect();
    const top = document.getElementById('thread').getBoundingClientRect().y;
    const bottom = document.getElementById('dock').getBoundingClientRect().y;
    return { x: main.x, y: top, width: main.width, height: bottom - top };
  });

// A press is a key moment: the pointer's arrival, the pulse and what it opens play at 1×.
async function press(page, rec, selector, { click = true } = {}) {
  await pointAt(page, rec, selector);
  rec.mark('key');
  await page.evaluate(() => {
    const c = document.getElementById('rec-cursor');
    c.classList.remove('is-down');
    void c.offsetWidth;
    c.classList.add('is-down');
  });
  await page.waitForTimeout(160);
  if (click) await page.locator(selector).first().click();
}

// ── conversations drawn by the app's own renderer ───────────────────
// Put the stage helpers in the page: hide the empty home, hand back the renderer.
// `__mark` (exposed by the recorder) logs a moment from inside the page.
const STAGE = () => {
  const w = /** @type {any} */ (window);
  w.__stage = async () => {
    document.getElementById('empty-state').hidden = true;
    document.getElementById('app').classList.remove('is-fresh');
    // The transcript follows what is written at its end, as it does live.
    const thread = document.getElementById('thread');
    new w.MutationObserver(() => {
      thread.scrollTop = thread.scrollHeight;
    }).observe(document.getElementById('messages'), { childList: true, subtree: true, characterData: true });
    return import('/js/render.js');
  };
  // A new block of the reply: one per model step.
  w.__block = (render) => {
    const turn = render.assistantMessage();
    document.getElementById('messages').append(turn.node);
    return turn;
  };
  w.__sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  w.__stream = async (turn, text, every = 40) => {
    for (const word of text.split(/(?<= )/)) {
      turn.appendText(word);
      await w.__sleep(every);
    }
  };
};

// ── the scenes ───────────────────────────────────────────────────────
// Named for what they show; `step` is the old guide's step each one illustrates.
// What comes before `rec.begin()` is set-up and is cut from the clip.
const SCENES = {
  // A web search with its sources, an answer that cites them, and a Word report made by create_file.
  search: {
    step: 1,
    async play({ page, lang, rec, assets }) {
      await page.evaluate(STAGE);
      rec.begin();
      await page.waitForTimeout(700);
      await rec.zoom(await thread(page));
      await page.evaluate(
        async ({ ask, results, answer, made }) => {
          const w = /** @type {any} */ (window);
          const r = await w.__stage();
          const messages = document.getElementById('messages');
          messages.append(r.userMessage(ask, [], null, new Date()));
          await w.__mark('key', { ms: 900 });
          await w.__sleep(1000);
          // A block per model step, as a live turn draws them.
          const search = w.__block(r).startTool({ id: 's1', name: 'web_search', input: { query: ask } });
          await w.__mark('load');
          await w.__sleep(1500);
          search.complete({ content: results, ms: 1400 });
          await w.__mark('key');
          await w.__sleep(500);
          // A live turn folds the search once the answer starts.
          /** @type {HTMLDetailsElement} */ (document.querySelector('#messages .block.web')).open = false;
          const turn = w.__block(r);
          await w.__mark('type');
          await w.__stream(turn, answer);
          const file = turn.startTool({ id: 'f1', name: 'create_file', input: { name: made.file.name, format: 'docx', content: '…' } });
          await w.__mark('load');
          await w.__sleep(900);
          file.complete({ content: made.content, ms: 900, file: made.file });
          turn.finish(new Date());
          await w.__mark('key', { ms: 700 });
        },
        { ask: COPY[lang].ask1, results: searchResult(COPY[lang].results1), answer: COPY[lang].answer1, made: assets.doc },
      );
      await page.waitForTimeout(1300);
      // The search folds itself when it is done; opened, it lists what was found.
      await rec.zoom('#messages .block.web');
      await press(page, rec, '#messages .block.web > summary');
      await page.waitForTimeout(500);
      rec.mark('key', { ms: 1000 });
      await page.waitForTimeout(900);
      rec.still();
      await page.waitForTimeout(900);
    },
  },

  // The cloud computer: Python draws a chart, then its browser visits a shop.
  computer: {
    step: 4,
    async play({ page, lang, rec, assets }) {
      await page.evaluate(STAGE);
      rec.begin();
      await page.waitForTimeout(700);
      await rec.zoom(await thread(page));
      const words = COPY[lang];
      await page.evaluate(
        async ({ ask, title, python, result, between, after, chart, shots }) => {
          const w = /** @type {any} */ (window);
          const r = await w.__stage();
          const messages = document.getElementById('messages');
          messages.append(r.userMessage(ask, [], null, new Date()));
          await w.__mark('key', { ms: 900 });
          await w.__sleep(1000);
          // A block per model step, as a live turn draws them: the cell, then a
          // sentence and the first browser step, the next step, the last words.
          const run = w.__block(r).startTool({ id: 'p1', name: 'sandbox_run', input: { title, python } });
          await w.__mark('load');
          await w.__sleep(2600);
          run.complete({ content: result, ms: 2400, file: chart });
          await w.__mark('key', { ms: 900 });
          await w.__sleep(1200);
          const said = w.__block(r);
          await w.__mark('type');
          await w.__stream(said, between, 35);
          const steps = [
            [said, { action: 'open', url: 'https://shop.example.com/?q=tai-nghe' }, shots[0]],
            [w.__block(r), { action: 'click', ref: 12 }, shots[1]],
          ];
          for (const [i, [turn, input, shot]] of steps.entries()) {
            const step = turn.startTool({ id: `b${i}`, name: 'cloud_browser', input });
            await w.__mark('load');
            await w.__sleep(1200);
            step.complete({ content: 'ok', ms: 1100, shot: { id: shot } });
            await w.__mark('key', { ms: 300 });
            await w.__sleep(700);
          }
          const last = w.__block(r);
          await w.__mark('type');
          await w.__stream(last, after, 35);
          last.finish(new Date());
          await w.__mark('key', { ms: 900 });
        },
        { ask: words.ask4, title: words.title4, python: words.python4, result: pythonResult(words.printed4, assets.chart), between: words.between4, after: words.after4, chart: assets.chart, shots: assets.shots },
      );
      await page.waitForTimeout(800);
      rec.still();
      await page.waitForTimeout(1000);
    },
  },

  // The mode button beside Send, and its five levels.
  autonomy: {
    step: 5,
    async play({ page, rec }) {
      rec.begin();
      await page.waitForTimeout(700);
      await rec.zoom('#policy-chip', { align: 'bottom' });
      await press(page, rec, '#policy-chip');
      await page.waitForTimeout(500);
      // The levels from the top, the default first; the effort row under them matters less.
      await rec.zoom('#policy-menu', { align: 'top' });
      const count = await page.locator('#policy-menu .menu__item').count();
      rec.mark('key', { ms: count * 750 + 600 });
      for (let i = 0; i < count; i += 1) await pointAt(page, rec, `#policy-menu .menu__item >> nth=${i}`, { wait: 750 });
      await pointAt(page, rec, '#policy-menu .menu__item >> nth=0', { wait: 600 });
      rec.still();
      await page.waitForTimeout(700);
    },
  },

  // Automations, with one scheduled task on its clock; then the Bot page, where Chief is waiting.
  automations: {
    step: 6,
    async play({ page, rec }) {
      rec.begin();
      await page.waitForTimeout(700);
      await rec.zoom('#open-automations', { align: 'top' });
      await press(page, rec, '#open-automations');
      await page.waitForTimeout(900);
      await rec.zoom('[data-auto-tab="scheduled"]', { align: 'top' });
      await press(page, rec, '[data-auto-tab="scheduled"]');
      await page.waitForTimeout(700);
      rec.mark('key', { ms: 1000 });
      await page.waitForTimeout(700);
      rec.still();
      await page.waitForTimeout(600);
      await rec.zoom('#open-bots', { align: 'top' });
      await press(page, rec, '#open-bots');
      await page.waitForTimeout(1500);
      await rec.zoom('#main');
      rec.mark('key', { ms: 1200 });
      await page.waitForTimeout(1500);
    },
  },

  // A suggestion from the guide goes into the box; sending it starts the work.
  'first-task': {
    step: 7,
    async play({ page, lang, rec }) {
      await page.evaluate(STAGE);
      await page.evaluate(() => document.getElementById('open-onboarding').click());
      await page.waitForTimeout(400);
      for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
      // The guide's own clip stays out of this one: a clip inside itself would
      // show whatever the last recording happened to be.
      await page.evaluate(() => {
        /** @type {HTMLVideoElement} */ (document.getElementById('onb-video')).pause();
        document.getElementById('onb-media').hidden = true;
      });
      await page.waitForTimeout(300);
      await raise(page);
      rec.begin();
      await page.waitForTimeout(700);
      // The step's title and the first suggestions: the ones pointed at and pressed.
      await rec.zoom('#onb-body .onb__title', { align: 'top', alignX: 'left' });
      await pointAt(page, rec, '#onb-body .onb__try >> nth=1', { wait: 600 });
      await press(page, rec, '#onb-body .onb__try >> nth=0');
      await page.waitForTimeout(500);
      await rec.zoom('#dock', { align: 'bottom' });
      rec.mark('key', { ms: 900 });
      await page.waitForTimeout(900);
      await press(page, rec, '#send', { click: false });
      await rec.zoom(await thread(page));
      await page.evaluate(
        async ({ results, answer }) => {
          const w = /** @type {any} */ (window);
          const r = await w.__stage();
          const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
          // Exactly what the suggestion put in the box, as sending it would.
          const ask = input.value;
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const messages = document.getElementById('messages');
          messages.append(r.userMessage(ask, [], null, new Date()));
          await w.__sleep(600);
          const search = w.__block(r).startTool({ id: 's6', name: 'web_search', input: { query: ask } });
          await w.__mark('load');
          await w.__sleep(1400);
          search.complete({ content: results, ms: 1300 });
          await w.__mark('key');
          await w.__sleep(400);
          const turn = w.__block(r);
          await w.__mark('type');
          await w.__stream(turn, answer, 22);
          turn.finish(new Date());
          await w.__mark('key', { ms: 900 });
        },
        { results: searchResult(COPY[lang].results6), answer: COPY[lang].answer6 },
      );
      await page.waitForTimeout(700);
      rec.still();
      await page.waitForTimeout(900);
    },
  },
};
// The old guide's step numbers, for `--step=N`.
const BY_STEP = Object.fromEntries(Object.entries(SCENES).map(([name, scene]) => [scene.step, name]));
const onlyScene = arg('scene') || (arg('step') ? BY_STEP[Number(arg('step'))] : null);
if (onlyScene && !SCENES[onlyScene]) throw new Error(`No scene called ${onlyScene}. The scenes: ${Object.keys(SCENES).join(', ')}.`);

// ── recording ────────────────────────────────────────────────────────
async function record(lang, name, assets) {
  const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: CAPTURE_SCALE, colorScheme: 'dark' });
  await context.addCookies(cookies.map((c) => ({ ...c, url: base })));
  await context.addInitScript((language) => localStorage.setItem('ai-remote-language', language), lang);
  const page = await context.newPage();
  page.on('pageerror', (err) => console.log(`  [page error] ${err.message}`));
  const dir = path.join(OUT, lang);
  fs.mkdirSync(dir, { recursive: true });
  const rec = recorder(page);
  await page.exposeFunction('__mark', (kind, extra) => rec.mark(kind, extra || {}));
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.waitForSelector('#model-chip', { state: 'visible' });
  await page.waitForTimeout(1000);
  await addPointer(page);
  const capture = await startCapture(page, { width: SIZE.width * CAPTURE_SCALE, height: SIZE.height * CAPTURE_SCALE, quality: 92 });
  try {
    await SCENES[name].play({ page, lang, rec, assets });
    rec.finish();
    const frames = await capture.stop();
    await context.close();
    const list = writeConcat(frames, rec.t0, rec.end, path.join(capture.dir, 'frames.ffconcat'));
    const segments = pacedSegments(rec.events);
    if (process.env.CLIP_DEBUG) console.log(JSON.stringify({ events: rec.events, shots: rec.shots, segments }));
    const scaled = (box) => ({ x: box.x * CAPTURE_SCALE, y: box.y * CAPTURE_SCALE, width: box.width * CAPTURE_SCALE, height: box.height * CAPTURE_SCALE });
    const crop = rec.shots.map(({ t, rect }) => ({ t, ...scaled(rect) }));
    const out = path.join(dir, `${name}.mp4`);
    posterFrom(frames, rec.poster.t, scaled(rec.poster.box), path.join(dir, `${name}.jpg`), { ffmpeg: FFMPEG });
    const facts = await encodePaced(list, segments, out, { crf: 20, badge: true, crop, size: { width: BOX.width * CAPTURE_SCALE, height: BOX.height * CAPTURE_SCALE }, ffmpeg: FFMPEG });
    console.log(`  ${lang}/${name}.mp4  ${(facts.bytes / 1024 / 1024).toFixed(2)} MB  ${facts.duration.toFixed(1)} s (from ${(rec.end - rec.t0) / 1000} s)  ${facts.width}×${facts.height}  ${Math.round(facts.bitrate / 1000)} kb/s  ${frames.length} frames drawn`);
  } finally {
    if (process.env.CLIP_DEBUG) console.log(`  frames kept in ${capture.dir}`);
    else fs.rmSync(capture.dir, { recursive: true, force: true });
  }
}

try {
  for (const lang of onlyLang ? [onlyLang] : ['vi', 'en']) {
    // The account's own language, so the app does not switch back as it boots.
    await call('PUT', '/api/prefs', { language: lang, onboarded: true });
    const made = await executeTool({ user, name: 'create_file', input: { name: COPY[lang].doc, format: 'docx', content: COPY[lang].docBody }, chatId: null });
    if (made.isError || !made.file?.id) throw new Error(`create_file made nothing: ${made.content}`);
    const assets = {
      doc: { content: made.content, file: made.file },
      chart: await upload('figure-1.png', 'image/png', await chart(lang)),
      shots: [(await upload('shop-1.jpg', 'image/jpeg', await shopShot(lang, false))).id, (await upload('shop-2.jpg', 'image/jpeg', await shopShot(lang, true))).id],
    };
    for (const name of Object.keys(SCENES)) {
      if (onlyScene && name !== onlyScene) continue;
      if (name === 'automations') {
        // One scheduled task, made as the form makes it, so the page shows a real row.
        for (const { id } of (await call('GET', '/api/tasks')).tasks || []) await call('DELETE', `/api/tasks/${id}`);
        await call('POST', '/api/tasks', { ...COPY[lang].task6, tz: 'Asia/Ho_Chi_Minh' });
      }
      await call('PUT', '/api/providers/openrouter/key', { apiKey: 'demo-key-not-real-0000' });
      await call('PUT', '/api/prefs', { defaultModel: 'auto' });
      // A new model's announcement is somebody else's moment, and which one is
      // due depends on the model in use: answered "not now" until none is.
      for (let i = 0; i < 5; i += 1) {
        const { model: news } = await call('GET', '/api/models/news?tz=Asia%2FHo_Chi_Minh');
        if (!news) break;
        await call('POST', '/api/models/news', { id: news.id, action: 'decline' });
      }
      await record(lang, name, assets);
    }
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
