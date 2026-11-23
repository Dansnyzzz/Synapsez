// A stored file's bytes, read by the page itself: copying a picture, drawing on one, reading a paste
// (final review I-1). Every such read comes through here.
//
// A file kept in object storage reaches the page through a redirect to a link signed for a
// five-minute window, and the same file asked for twice in one window is the same link, whose answer
// the browser may keep for that window (server/blobs/r2.js). A plain <img> in the viewer or the
// gallery fetches that link without asking for CORS, and storage answers such a request with no
// Access-Control-Allow-Origin and no Vary. A read that does ask for CORS (fetch, or an <img> with
// crossOrigin) could then be answered from that kept copy, and refused. So these reads always go to
// the network (`cache: 'no-store'`), and a picture is drawn from a blob: URL of what came back, which
// the page policy's img-src allows and which needs no CORS to draw onto a canvas and read back.

/**
 * The bytes at `url`, fetched afresh, never from the browser's cache.
 *
 * @param {string} url
 * @returns {Promise<Blob>}
 */
export async function freshBlob(url) {
  const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}

/**
 * A picture at `url` as an address a canvas can draw from and read back: a blob: URL of bytes
 * fetched afresh, let go by `release` once the picture is no longer needed. A blob: or data: address
 * is already one, and is handed back as it is.
 *
 * @param {string} url
 * @returns {Promise<{ src: string, release: () => void }>}
 */
export async function freshPicture(url) {
  if (/^(?:blob|data):/i.test(String(url))) return { src: url, release: () => {} };
  const src = URL.createObjectURL(await freshBlob(url));
  return { src, release: () => URL.revokeObjectURL(src) };
}
