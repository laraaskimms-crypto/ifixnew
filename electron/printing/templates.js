const { ReceiptBuilder } = require('./builder');
const { renderImageRaster } = require('./raster');

// Both builders take an already-formatted "payload" object (numbers
// pre-formatted as strings, labels already translated) built on the
// renderer side by src/lib/printer.js — this module is a pure layout
// engine and deliberately knows nothing about i18n/currency formatting.

async function buildReceiptBuffer(payload, printerConfig = {}) {
  const b = new ReceiptBuilder({ charsPerLine: printerConfig.charsPerLine || 42, codepage: printerConfig.codepage, rasterWidthPx: printerConfig.rasterWidthPx });

  b.align('center');

  if (printerConfig.printImages !== false && payload.header?.storeLogo) {
    const raster = await renderImageRaster(payload.header.storeLogo);
    if (raster) b.raw(raster).blank(1);
  }

  b.bold(true).size(2, 2).line(payload.header?.storeName || '').size(1, 1).bold(false);
  if (payload.header?.storeAddress) b.line(payload.header.storeAddress);
  if (payload.header?.storePhone) b.line(payload.header.storePhone);

  b.hr('=');
  b.bold(true).line(`*** ${payload.badge || 'RECEIPT'} ***`).bold(false);
  b.align('left');

  (payload.meta || []).forEach((m) => b.kv(`${m.label}:`, String(m.value)));

  b.hr('-');
  b.bold(true).row([
    { text: payload.columns?.item || 'Item', width: 0.4, align: 'left' },
    { text: payload.columns?.qty || 'Qty', width: 0.15, align: 'center' },
    { text: payload.columns?.price || 'Price', width: 0.2, align: 'right' },
    { text: payload.columns?.total || 'Total', width: 0.25, align: 'right' }
  ]).bold(false);
  b.hr('-');

  (payload.items || []).forEach((it) => {
    b.row([
      { text: it.name, width: 0.4, align: 'left' },
      { text: String(it.qty), width: 0.15, align: 'center' },
      { text: String(it.price), width: 0.2, align: 'right' },
      { text: String(it.total), width: 0.25, align: 'right' }
    ]);
  });

  b.hr('-');
  (payload.totals || []).forEach((row) => b.kv(row.label, String(row.value)));

  b.hr('=');
  if (payload.grandTotal) {
    b.bold(true).size(1, 2).kv(payload.grandTotal.label, String(payload.grandTotal.value)).size(1, 1).bold(false);
  }
  b.hr('=');

  // Payment method — its own slot (rather than folded into `totals`
  // above) so it always prints right after the grand total, matching the
  // field order the on-screen HTML receipt preview has always used.
  if (payload.payment) b.kv(payload.payment.label, String(payload.payment.value));
  if (payload.paid) b.kv(payload.paid.label, String(payload.paid.value));
  if (payload.change) b.kv(payload.change.label, String(payload.change.value));

  b.align('center').blank(1);
  (payload.footer?.thanks || []).forEach((line) => b.bold(true).line(line).bold(false));
  if (payload.footer?.tagline) b.line(payload.footer.tagline);

  if (printerConfig.printImages !== false) {
    if (payload.social?.facebookBarcode) {
      const raster = await renderImageRaster(payload.social.facebookBarcode);
      if (raster) b.blank(1).raw(raster);
    }
    if (payload.social?.instagramBarcode) {
      const raster = await renderImageRaster(payload.social.instagramBarcode);
      if (raster) b.blank(1).raw(raster);
    }
  }

  b.blank(1).line('- '.repeat(Math.floor(b.charsPerLine / 2)));
  b.feed(3).cut(true);
  return b.toBuffer();
}

async function buildTestPrintBuffer(printerConfig = {}) {
  const b = new ReceiptBuilder({ charsPerLine: printerConfig.charsPerLine || 42, codepage: printerConfig.codepage, rasterWidthPx: printerConfig.rasterWidthPx });

  b.align('center').bold(true).size(2, 2).line('TEST PRINT').size(1, 1).bold(false);
  b.hr('=');
  b.align('left');
  b.line(`Type: ${printerConfig.type || '-'}`);
  if (printerConfig.type === 'usb') b.line(`VID/PID: ${printerConfig.vendorId || 'auto'} / ${printerConfig.productId || 'auto'}`);
  if (printerConfig.type === 'network') b.line(`Host: ${printerConfig.host || '-'}:${printerConfig.port || 9100}`);
  if (printerConfig.type === 'serial') b.line(`Port: ${printerConfig.path || '-'} @ ${printerConfig.baudRate || 9600} baud`);
  b.line(`Time: ${new Date().toLocaleString()}`);
  b.hr('-');
  b.line('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  b.line('abcdefghijklmnopqrstuvwxyz 0123456789');
  b.line('!@#$%^&*()_+-=[]{}');
  b.line('Arabic / \u0627\u062e\u062a\u0628\u0627\u0631 \u0627\u0644\u0637\u0628\u0627\u0639\u0629');
  b.hr('-');
  b.align('center').line('If you can read this clearly,');
  b.align('center').line('this printer is configured correctly.');
  b.blank(2).cut(true);
  return b.toBuffer();
}

module.exports = { buildReceiptBuffer, buildTestPrintBuffer };
