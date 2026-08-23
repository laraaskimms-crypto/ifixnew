/**
 * Paper-size → characters-per-line mapping for thermal (ESC/POS) printing.
 *
 * V2 adds a Paper Size setting (58mm / 80mm) that POS System never exposed
 * — POS System's ReceiptBuilder always defaulted charsPerLine to 42 (see
 * builder.js's own doc comment: "42 for font A on an 80mm roll ... 32 for
 * a 58mm roll"), i.e. it already knew both numbers, just never let the
 * cashier choose between them. This module is the single source of truth
 * for that mapping so the renderer (Settings UI / receipt preview) and the
 * main process (actual print jobs) can never disagree on what "58mm" or
 * "80mm" means in columns.
 *
 * 42 cols / 80mm and 32 cols / 58mm are the standard Font-A column counts
 * for a 203dpi ESC/POS head at those roll widths — the same numbers
 * builder.js's rasterWidthPx default (charsPerLine * ~13.7 dots/char) was
 * already built around, so no changes were needed there: passing a
 * narrower charsPerLine through automatically narrows the raster width for
 * Arabic lines too (see builder.js's constructor).
 */
const PAPER_SIZES = {
  '58mm': { charsPerLine: 32, label: '58mm' },
  '80mm': { charsPerLine: 42, label: '80mm' }
};

const DEFAULT_PAPER_SIZE = '80mm';

function charsPerLineFor(paperSize) {
  return (PAPER_SIZES[paperSize] || PAPER_SIZES[DEFAULT_PAPER_SIZE]).charsPerLine;
}

/**
 * Same idea as PAPER_SIZES above, but for barcode/label printing — sizes
 * are the common Xprinter label roll dimensions (width × height, mm).
 * DOTS_PER_MM=8 is 203dpi (≈8 dots/mm), the same print-head resolution
 * the receipt path already assumes (see the 42-cols/80mm comment above:
 * 576 raster dots / 80mm ≈ 7.2, rounds to the same 203dpi class of head
 * every common Xprinter thermal unit — receipt or label — uses).
 */
const DOTS_PER_MM = 8;
const LABEL_SIZES = {
  '30x20': { widthMm: 30, heightMm: 20, label: '30×20mm' },
  '40x30': { widthMm: 40, heightMm: 30, label: '40×30mm' },
  '50x30': { widthMm: 50, heightMm: 30, label: '50×30mm' },
  '50x40': { widthMm: 50, heightMm: 40, label: '50×40mm' },
  '60x40': { widthMm: 60, heightMm: 40, label: '60×40mm' }
};
const DEFAULT_LABEL_SIZE = '40x30';

function dimsForLabelSize(labelSize) {
  const size = LABEL_SIZES[labelSize] || LABEL_SIZES[DEFAULT_LABEL_SIZE];
  return { widthDots: Math.round(size.widthMm * DOTS_PER_MM), heightDots: Math.round(size.heightMm * DOTS_PER_MM) };
}

module.exports = { PAPER_SIZES, DEFAULT_PAPER_SIZE, charsPerLineFor, LABEL_SIZES, DEFAULT_LABEL_SIZE, dimsForLabelSize };
