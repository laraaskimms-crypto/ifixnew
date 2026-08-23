const fs = require('fs');
const os = require('os');
const path = require('path');
const { encodeBarcode } = require('./barcode');

/**
 * Barcode-label rendering — the label counterpart to raster.js's
 * renderTextRaster/renderImageRaster. Exactly the same pipeline: build an
 * HTML snippet sized to the physical label in dots, load it in a hidden
 * Electron BrowserWindow, screenshot it, and (for actual printing) hand
 * the PNG to @node-escpos/core's Image/Printer to get ESC/POS raster (GS
 * v 0) bytes. See barcode.js's top comment for why the barcode itself is
 * drawn as plain bars in this same image rather than sent as a native
 * ESC/POS barcode command.
 *
 * `label` shape: { name, barcode, barcodeType, priceText, sku, showPrice,
 * showSku, align }. `dims`: { widthDots, heightDots } — see
 * paperSize.js's dimsForLabelSize().
 */
function buildLabelHTML(label, dims) {
  const { widthDots, heightDots } = dims;
  const encoded = encodeBarcode(label.barcode, label.barcodeType || 'CODE128');
  const totalUnits = encoded.bars.reduce((sum, b) => sum + b.width, 0);
  // Reserve ~14% of the label width as quiet-zone/side margin; the bars
  // fill the rest, scaled down (min 1px/module) if the code is long.
  const barcodeAreaWidth = Math.max(10, Math.round(widthDots * 0.86));
  const moduleWidth = Math.max(1, Math.min(3, barcodeAreaWidth / totalUnits));
  const barcodeHeightPx = Math.max(20, Math.round(heightDots * 0.36));

  const barsHTML = encoded.bars
    .map((b) => `<div style="display:inline-block;align-self:stretch;width:${(b.width * moduleWidth).toFixed(2)}px;background:${b.black ? '#000' : 'transparent'};"></div>`)
    .join('');

  const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const align = label.align === 'left' ? 'left' : label.align === 'right' ? 'right' : 'center';
  const flexAlign = align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center';
  const nameIsArabic = /[\u0600-\u06FF]/.test(label.name || '');

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:#fff;}
    #label{
      width:${widthDots}px;height:${heightDots}px;box-sizing:border-box;
      padding:${Math.round(heightDots * 0.04)}px ${Math.round(widthDots * 0.05)}px;
      display:flex;flex-direction:column;align-items:${flexAlign};justify-content:center;
      font-family:'Segoe UI','Tahoma','Arial',sans-serif;overflow:hidden;
    }
    .name{
      font-size:${Math.max(10, Math.round(widthDots * 0.075))}px;font-weight:700;
      text-align:${align};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
      max-width:100%;margin-bottom:2px;direction:${nameIsArabic ? 'rtl' : 'ltr'};
    }
    .bars{height:${barcodeHeightPx}px;white-space:nowrap;line-height:0;margin:2px 0;display:flex;}
    .code-text{
      font-size:${Math.max(9, Math.round(widthDots * 0.06))}px;letter-spacing:1px;
      font-family:'Consolas','Courier New',monospace;margin-bottom:2px;
    }
    .meta-row{display:flex;justify-content:space-between;width:100%;font-size:${Math.max(10, Math.round(widthDots * 0.075))}px;font-weight:700;}
    .sku{font-size:${Math.max(8, Math.round(widthDots * 0.055))}px;color:#333;font-weight:400;}
  </style></head><body>
    <div id="label">
      ${label.name ? `<div class="name">${escapeHtml(label.name)}</div>` : ''}
      <div class="bars">${barsHTML}</div>
      <div class="code-text">${escapeHtml(label.barcode)}</div>
      <div class="meta-row">
        <span>${label.showPrice !== false ? escapeHtml(label.priceText || '') : ''}</span>
        <span class="sku">${label.showSku !== false && label.sku ? escapeHtml(label.sku) : ''}</span>
      </div>
    </div>
  </body></html>`;
}

/** Renders the label to a PNG buffer (used for both print-preview and, in
 * renderLabelRasterBytes below, as the source image for the ESC/POS raster
 * conversion) — same capturePage() approach as raster.js. */
async function renderLabelPNG(label, dims) {
  // eslint-disable-next-line global-require
  const { BrowserWindow } = require('electron');
  const html = buildLabelHTML(label, dims);
  let win = null;
  try {
    win = new BrowserWindow({
      width: dims.widthDots,
      height: dims.heightDots,
      show: false,
      frame: false,
      webPreferences: { backgroundThrottling: false }
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const nativeImage = await win.webContents.capturePage({ x: 0, y: 0, width: dims.widthDots, height: dims.heightDots });
    return nativeImage.toPNG();
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
  }
}

/**
 * Converts the rendered label PNG into ESC/POS raster bytes, exactly like
 * raster.js's renderImageRaster (the in-memory "device" trick is copied
 * verbatim so we reuse @node-escpos/core's own image-encoding logic
 * instead of re-implementing GS v 0 dithering by hand).
 *
 * @param {number} density 1-5 (Settings → Label Printer → Print Density).
 *   Mapped to node-escpos/core's own raster modes rather than a raw,
 *   printer-specific "heating" command: 's8' (single-density) for fast/
 *   light prints, 'd8'/'d24' (double-density) for darker, more legible
 *   barcodes — the same 'd24' mode raster.js already uses for the store
 *   logo, just made configurable instead of hard-coded.
 */
async function renderLabelRasterBytes(label, dims, density = 3) {
  const pngBuffer = await renderLabelPNG(label, dims);
  const tmpFile = path.join(os.tmpdir(), `pos-label-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
  fs.writeFileSync(tmpFile, pngBuffer);
  try {
    // eslint-disable-next-line global-require
    const core = require('@node-escpos/core');
    const { Printer, Image } = core;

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
    if (typeof printer.image !== 'function') throw new Error('printer-image-render-unsupported');
    const mode = density >= 4 ? 'd24' : density <= 1 ? 's8' : 'd8';
    printer = await printer.image(image, mode);
    if (typeof printer.flush === 'function') {
      await printer.flush();
    } else if (typeof printer.close === 'function') {
      await printer.close();
    }
    if (!chunks.length) throw new Error('label-render-produced-no-data');
    return Buffer.concat(chunks);
  } finally {
    fs.unlink(tmpFile, () => {});
  }
}

module.exports = { buildLabelHTML, renderLabelPNG, renderLabelRasterBytes };
