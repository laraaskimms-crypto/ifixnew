const CMD = require('./commands');
const { renderLabelRasterBytes } = require('./labelRaster');
const { dimsForLabelSize, DEFAULT_LABEL_SIZE } = require('./paperSize');

/**
 * Builds one ESC/POS job that prints `count` copies of the same label —
 * this is the "batch printing (10/20/50 labels)" requirement. The label
 * image is rendered ONCE and its raster bytes repeated `count` times
 * (rather than re-rendering per copy), since every copy is pixel-identical
 * — this keeps a 50-label batch fast.
 *
 * A small feed (CMD.feed) separates copies instead of a cut: label rolls
 * are continuous stock with a gap/black-mark sensor, so most Xprinter
 * label printers auto-advance to the next label on their own — sending a
 * paper-cut command (meant for receipt rolls) here would be wrong for a
 * printer with no cutter, which is the common case for label printers.
 * This deliberately mirrors buildReceiptBuffer/buildTestPrintBuffer in
 * templates.js (INIT first, single `_sendToPrinter` job) while staying in
 * its own file since label jobs are raster-first, not built through
 * ReceiptBuilder like text receipts are.
 */
async function buildLabelJobBuffer(label, printerConfig = {}, count = 1) {
  const dims = dimsForLabelSize(printerConfig.labelSize || DEFAULT_LABEL_SIZE);
  const raster = await renderLabelRasterBytes(label, dims, Number(printerConfig.density) || 3);
  const copies = Math.max(1, Math.min(500, Math.round(Number(count) || 1)));

  const chunks = [CMD.INIT];
  for (let i = 0; i < copies; i++) {
    chunks.push(raster);
    chunks.push(CMD.feed(2));
  }
  return Buffer.concat(chunks);
}

module.exports = { buildLabelJobBuffer };
