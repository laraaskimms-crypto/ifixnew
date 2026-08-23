// Barcode/label printing — the label counterpart to printer.js's receipt
// functions, kept in its own module for the same reason printerService.js
// keeps printLabels() separate from printReceipt() on the main-process
// side: a different printer connection (settings.labelPrinter), a
// different job shape, and a UI (the "Print Barcode" modal) that has
// nothing to do with the receipt/cart flow.
import { t } from '../i18n/index.js';

// Generates a barcode value for a product that doesn't have one yet.
// Not guaranteed unique on its own — callers (see products.js) must verify
// via getProductByBarcode() and regenerate on the rare collision, exactly
// like any other "assign a new unique-ish id" pattern. 13 numeric digits:
// long enough to make collisions very unlikely, short enough to print
// cleanly under a CODE128 barcode on a small label, and digits-only so it
// reads naturally next to typical retail barcodes.
export function generateBarcodeValue() {
  const timePart = Date.now().toString().slice(-10);
  const randomPart = String(Math.floor(Math.random() * 900) + 100);
  return `${timePart}${randomPart}`.slice(-13);
}

// Builds the { name, barcode, barcodeType, priceText, sku, showPrice,
// showSku, align } shape electron/printing/labelRaster.js expects, from a
// product row + the current label-printer settings + the modal's
// checkboxes. Kept as its own function so the preview call and the real
// print call always build the exact same label payload.
export function buildLabelPayload(product, labelPrinterConfig, options = {}) {
  const cfg = labelPrinterConfig || {};
  return {
    name: product.name || '',
    barcode: product.barcode || '',
    barcodeType: options.barcodeType || cfg.barcodeType || 'CODE128',
    priceText: options.showPrice === false ? '' : `${Number(product.price || 0).toFixed(2)}`,
    sku: product.sku || '',
    showPrice: options.showPrice !== false,
    showSku: options.showSku !== false,
    align: cfg.align || 'center'
  };
}

// Renders a label to a PNG data URL for the "Print Preview" step — no
// printer connection is touched for this, purely a render (see
// printerService.previewLabel).
export async function previewBarcodeLabel(label, labelSize) {
  if (!window.electronAPI?.isElectron) return { success: false, reason: 'not-electron' };
  return window.electronAPI.printer.previewLabel(label, labelSize);
}

// Prints `count` copies of one label to the configured label printer.
// Mirrors printReceipt()'s error-surfacing contract in printer.js: never
// silently swallows a failed job — throws with the printer's own reason
// so the modal can show a clear "printer offline/unavailable" message
// instead of looking like nothing happened.
export async function printBarcodeLabels(label, printerConfig, count = 1) {
  if (!window.electronAPI?.isElectron) {
    throw new Error(t('printer_not_configured'));
  }
  if (!printerConfig || !printerConfig.type) {
    throw new Error(t('printer_not_configured'));
  }
  const result = await window.electronAPI.printer.printLabels(label, printerConfig, count);
  if (result && result.success === false) {
    const err = new Error(result.reason || 'print-failed');
    throw err;
  }
  return result;
}

export async function testPrintLabelPrinter(printerConfig) {
  if (!window.electronAPI?.isElectron) return { success: false, reason: 'not-electron' };
  return window.electronAPI.printer.testPrintLabel(printerConfig);
}
