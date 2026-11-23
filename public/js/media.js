/**
 * Copy and download, for a picture in the transcript.
 *
 * A chart, a diagram or a generated image is something people want to take
 * away — into a slide, a message, a report. The two buttons sit in the
 * picture's top-right corner and appear while it is pointed at (or focused from
 * the keyboard), the way every image viewer does it, so the picture is not
 * permanently covered by controls.
 *
 * An SVG is copied and downloaded as a PNG: that is what pastes into a chat, a
 * document or a slide. It is drawn at twice its size so it stays sharp, onto
 * the surface colour it was designed for — the chart's text is light, and a
 * transparent PNG pasted onto a white page would lose it.
 */
import { t } from './i18n.js';
import { freshPicture } from './fresh-file.js';
// A cycle (render.js imports this file), safe because `toast` is a hoisted
// function called at click time, long after both modules have loaded.
import { toast } from './render.js';

const ICON_COPY =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<rect x="7" y="7" width="9.5" height="9.5" rx="2" /><path d="M13 4.5H5.5A1.5 1.5 0 0 0 4 6v7.5" /></svg>';
const ICON_DONE =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">' +
  '<path d="M4.5 10.5l3.5 3.5 7.5-8" /></svg>';
const ICON_DOWNLOAD =
  '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">' +
  '<path d="M10 3.5v9M6 9l4 4 4-4M4 15.5h12" /></svg>';

/** The page's own background, so an exported picture keeps the ground it was drawn on. */
function surfaceColour() {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--bg-elev').trim();
  return value || '#12161c';
}

/**
 * An `<svg>` element as a PNG blob.
 *
 * Serialised from a clone given explicit pixel dimensions — a chart is drawn
 * `width="100%"`, which means nothing outside the page it sits in.
 */
export async function svgToPng(svg, { scale = 2, background = surfaceColour() } = {}) {
  const box = svg.viewBox?.baseVal;
  const rect = svg.getBoundingClientRect();
  const width = Math.round(box?.width || rect.width || 720);
  const height = Math.round(box?.height || rect.height || 360);

  const clone = /** @type {SVGSVGElement} */ (svg.cloneNode(true));
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  // Its ink as the page shows it, since the page's stylesheet does not come along:
  // the attributes are written for a dark ground, and on a light theme's white
  // background the labels of the saved picture would not be there at all.
  const live = svg.querySelectorAll('text, line');
  clone.querySelectorAll('text, line').forEach((node, i) => {
    const style = getComputedStyle(live[i]);
    if (node.nodeName === 'text') node.setAttribute('fill', style.fill);
    else node.setAttribute('stroke', style.stroke);
  });
  // The live guide line and dimming are for reading on screen, not for keeping.
  clone.querySelectorAll('.chart__guide').forEach((n) => n.remove());
  clone.classList.remove('is-reading');

  const source = new globalThis.XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no image'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A file-system-safe name from a caption. */
export function fileNameFrom(title, extension) {
  const base = String(title || 'image')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${base || 'image'}.${extension}`;
}

function iconButton(label, icon) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'media-tools__btn';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = icon;
  return button;
}

/**
 * The corner toolbar.
 *
 * @param {{ blob: () => Promise<Blob>, name: string }} source  how to get the
 *   picture's bytes, asked only when a button is pressed, and what to call it.
 */
export function mediaTools({ blob, name }) {
  const bar = document.createElement('div');
  bar.className = 'media-tools';

  const copy = iconButton(t('media.copy'), ICON_COPY);
  copy.addEventListener('click', async (event) => {
    event.stopPropagation();
    try {
      // The promise, not the blob: Safari only allows a clipboard write that
      // begins inside the click, and drawing the PNG takes a moment.
      const pending = blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pending })]);
      copy.innerHTML = ICON_DONE;
      copy.title = t('media.copied');
      setTimeout(() => {
        copy.innerHTML = ICON_COPY;
        copy.title = t('media.copy');
      }, 1400);
    } catch {
      // Said out loud: a changed tooltip is a failure nobody hears.
      copy.title = t('media.copyFailed');
      toast(t('media.copyFailed'), 'error');
    }
  });

  const download = iconButton(t('media.download'), ICON_DOWNLOAD);
  download.addEventListener('click', async (event) => {
    event.stopPropagation();
    try {
      const url = URL.createObjectURL(await blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      download.title = t('media.downloadFailed');
      toast(t('media.downloadFailed'), 'error');
    }
  });

  bar.append(copy, download);
  return bar;
}

// A recording kept in object storage plays from a signed link that lasts minutes (Task 5,
// server/blobs/r2.js), so one sought into or carried on after that is refused its next piece. Its
// error asks this app for it again, which signs a fresh link, and it goes on from where it was,
// playing if it was (Task 5 review, concern 3).
//
// Once it has loaded again (`loadedmetadata` or `playing`), it may ask once more, so a long
// recording paused past two links' ends still comes back (Task 5 re-review). Never twice within a
// minute: a fresh link lasts at least five, so an error that soon after asking is a real one, and
// stays for the person to see rather than asking forever. One that fails to load again is left too.
// `now` is for tests.
const ASK_AGAIN_AFTER_MS = 60_000;
export function replayOnce(media, now = () => Date.now()) {
  let askedAt = -Infinity;
  const onError = () => {
    if (now() - askedAt < ASK_AGAIN_AFTER_MS) return;
    askedAt = now();
    media.dataset.replayed = '1';
    const at = Number(media.currentTime) || 0;
    const playing = !media.paused;
    const back = () => {
      media.removeEventListener('loadedmetadata', back);
      media.removeEventListener('playing', back);
      if (at) media.currentTime = at;
      if (playing) Promise.resolve(media.play()).catch(() => {});
      media.addEventListener('error', onError, { once: true });
    };
    media.addEventListener('loadedmetadata', back);
    media.addEventListener('playing', back);
    // The same address: this app answers it with a link signed now.
    media.src = media.getAttribute('src') || '';
  };
  media.addEventListener('error', onError, { once: true });
}

/** An image already on the server, as a PNG blob (clipboards take PNG, not JPEG). */
export async function imageUrlToPng(src) {
  // A picture kept in object storage arrives from there (a redirect, Task 5), and the one on screen
  // may have been kept by the browser without CORS: fetched afresh and drawn from a blob: URL, the
  // canvas can be read back whatever the browser kept (fresh-file.js, final review I-1).
  const picture = await freshPicture(src);
  try {
    const img = new Image();
    img.src = picture.src;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    return await new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no image'))), 'image/png'),
    );
  } finally {
    picture.release();
  }
}
