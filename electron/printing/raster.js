const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Renders a line of TEXT into ESC/POS raster-bitmap bytes by drawing it
 * offscreen in a hidden Electron BrowserWindow and screenshotting the
 * result — used as the Arabic text path instead of the CP864 codepage
 * text mode in builder.js.
 *
 * WHY THIS EXISTS (see builder.js's ARABIC_RE / CODEPAGES comment for the
 * original codepage-based design): that design assumed iconv-lite's
 * 'cp864' table maps plain Arabic Unicode letters (e.g. U+0627 ا) to the
 * CP864 byte values a Rongta/XPrinter/HPRT/GPrinter ROM expects. It does
 * NOT. iconv-lite's generated cp864 table (encodings/sbcs-data-generated.js)
 * only contains Arabic PRESENTATION-FORM glyphs (contextual
 * initial/medial/final/isolated shapes, e.g. U+FE8D ﺍ, U+FED3 ﻓ) — the
 * shaped forms a pre-Unicode DOS-era app was expected to compute itself
 * before sending bytes. Plain Arabic text as authored anywhere in this
 * app's data (customer names, product names, notes) is NOT in that table
 * at all, so iconv.encode() falls back to '?' (0x3F) for virtually every
 * Arabic character — this was verified directly: encoding the entire
 * U+0600–06FF Arabic block through iconv-lite's cp864 produces 240 of 256
 * unmapped '?' bytes. Pre-shaping the text (e.g. with an Arabic-reshaper
 * library) before encoding measurably helps but still leaves a large
 * fraction of characters unmapped, because iconv-lite's table itself has
 * gaps (several byte slots are simply U+FFFD/unassigned) — this is a
 * limitation of the table data, not something fixable by changing which
 * ESC t codepage id is sent (see builder.js's CODEPAGES.cp864.escT, which
 * IS correct — table 22/0x16 on Rongta hardware).
 *
 * Rendering to a bitmap sidesteps the codepage question entirely: Chromium
 * (via Electron) already has a full Arabic text-shaping + bidi engine, so
 * the exact same glyphs the on-screen receipt preview shows are what get
 * printed, on ANY ESC/POS printer regardless of which Arabic codepage
 * table (or lack of one) its ROM implements. The only cost is print speed
 * (an image row prints slower than the equivalent text row), which is why
 * plain Latin/numeric lines in builder.js still go through the fast
 * CP437 text path unchanged — only lines containing Arabic characters are
 * rasterized.
 *
 * NOT YET VERIFIED AGAINST PHYSICAL HARDWARE — the codepage bug above was
 * confirmed by direct testing of the encoding library in isolation, but
 * this rendering path itself (window sizing, DPI-to-dots assumption of
 * ~13.7px/char at 42 cols ≈ 576 dots for an 80mm/203dpi head) has not been
 * run against a real printer. Send a real Test Print after this change and
 * adjust `rasterWidthPx` (see builder.js) if the Arabic lines print
 * narrower/wider than the Latin lines on the same receipt.
 */
async function renderTextRaster(text, { widthDots = 576, align = 'left', bold = false, fontSizePx = null, lineHeight = 1.35 } = {}) {
  if (!text) return null;
  let win = null;
  let tmpFile = null;
  try {
    // eslint-disable-next-line global-require
    const { BrowserWindow } = require('electron');
    // eslint-disable-next-line global-require
    const core = require('@node-escpos/core');
    const { Printer, Image } = core;

    const size = fontSizePx || Math.max(20, Math.round(widthDots / 24));
    const isArabic = /[\u0600-\u06FF\u0750-\u077F]/.test(text);
    const dir = isArabic ? 'rtl' : 'ltr';
    const escaped = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : (isArabic ? 'right' : 'left');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;padding:0;background:#fff;}
      #t{
        width:${widthDots}px;
        font-family:'Segoe UI','Tahoma','Arial',sans-serif;
        font-size:${size}px;
        font-weight:${bold ? 800 : 400};
        line-height:${lineHeight};
        color:#000;
        direction:${dir};
        text-align:${textAlign};
        white-space:pre-wrap;
        word-break:break-word;
        padding:1px 3px;
        box-sizing:border-box;
      }
    </style></head><body><div id="t">${escaped}</div></body></html>`;

    win = new BrowserWindow({
      width: widthDots,
      height: Math.max(20, size * 2),
      show: false,
      frame: false,
      webPreferences: { backgroundThrottling: false }
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const contentHeight = await win.webContents.executeJavaScript(
      'Math.ceil(document.getElementById("t").getBoundingClientRect().height)'
    );
    const h = Math.max(1, contentHeight || size * 2);
    win.setContentSize(widthDots, h);
    const nativeImage = await win.webContents.capturePage({ x: 0, y: 0, width: widthDots, height: h });
    const pngBuffer = nativeImage.toPNG();

    tmpFile = path.join(os.tmpdir(), `pos-text-raster-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
    fs.writeFileSync(tmpFile, pngBuffer);

    const chunks = [];
    const memoryDevice = {
      open: (cb) => cb && cb(null),
      write: (data, cb) => {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        if (cb) cb(null);
      },
      close: (cb) => cb && cb(null)
    };
    const image = await Image.load(tmpFile);
    let printer = new Printer(memoryDevice, {});
    if (typeof printer.image !== 'function') return null;
    printer = await printer.image(image, 'd24');
    if (typeof printer.flush === 'function') {
      await printer.flush();
    } else if (typeof printer.close === 'function') {
      await printer.close();
    }
    return chunks.length ? Buffer.concat(chunks) : null;
  } catch (err) {
    console.error('[printing] text raster failed, will fall back to CP864 codepage text:', err.message);
    return null;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    if (tmpFile) fs.unlink(tmpFile, () => {});
  }
}

/**
 * Converts a base64 data-URL image (store logo, Facebook/Instagram
 * barcode) into ESC/POS raster-bitmap bytes (GS v 0), ready to splice
 * straight into a ReceiptBuilder buffer via `.raw()`.
 *
 * This is the one place this printing subsystem leans on @node-escpos/core
 * directly, rather than the hand-rolled builder in builder.js — image
 * decode + monochrome dithering is genuinely hard to get right and is
 * exactly the kind of thing worth delegating to a maintained library. It's
 * deliberately isolated behind a small, always-non-throwing function: if
 * the optional dependency isn't installed, or a specific printer's image
 * command set doesn't like the output, the receipt still prints correctly
 * — it just prints without the logo/barcode, exactly like the old HTML
 * path already degraded gracefully when `settings.storeLogo` was empty.
 *
 * @returns {Promise<Buffer|null>} raw ESC/POS bytes, or null if the image
 *   couldn't be rendered (never throws).
 */
async function renderImageRaster(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image')) return null;

  let tmpFile = null;
  try {
    // eslint-disable-next-line global-require
    const core = require('@node-escpos/core');
    const { Printer, Image } = core;

    const match = /^data:image\/(\w+);base64,(.+)$/.exec(dataUrl);
    if (!match) return null;
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const bytes = Buffer.from(match[2], 'base64');

    tmpFile = path.join(os.tmpdir(), `pos-print-img-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`);
    fs.writeFileSync(tmpFile, bytes);

    // A tiny in-memory "device" that just records everything written to
    // it instead of talking to real hardware — lets us reuse core's own
    // Printer.image() encoding logic to get correct raster bytes without
    // needing a live printer connection at settings-save/preview time.
    const chunks = [];
    const memoryDevice = {
      open: (cb) => cb && cb(null),
      write: (data, cb) => {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
        if (cb) cb(null);
      },
      close: (cb) => cb && cb(null)
    };

    const image = await Image.load(tmpFile);
    let printer = new Printer(memoryDevice, {});
    if (typeof printer.image !== 'function') return null;
    // 'd24' = double-density, 24-dot raster — good balance of detail vs.
    // print time for a small logo/barcode image on an 80mm roll.
    //
    // IMPORTANT: unlike the old escpos API, this core's .image() is async
    // and returns a NEW printer instance with the image applied to its
    // buffer — it does not mutate `printer` in place. The return value
    // MUST be captured (see the library's own README: `printer = await
    // printer.image(image, ...)`); discarding it silently drops the image.
    printer = await printer.image(image, 'd24');
    // The buffer isn't written to the device until flushed — text/barcode
    // commands elsewhere in this app's real print jobs get flushed
    // implicitly by the final .cut()/.close(), but this standalone
    // in-memory render never calls either, so nothing would ever reach
    // memoryDevice.write() without an explicit flush here.
    if (typeof printer.flush === 'function') {
      await printer.flush();
    } else if (typeof printer.close === 'function') {
      await printer.close();
    }
    return chunks.length ? Buffer.concat(chunks) : null;
  } catch (err) {
    console.error('[printing] image raster skipped (non-fatal):', err.message);
    return null;
  } finally {
    if (tmpFile) fs.unlink(tmpFile, () => {});
  }
}

module.exports = { renderImageRaster, renderTextRaster };
