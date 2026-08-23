// Paper-size → characters-per-line mapping for thermal (ESC/POS) printers.
// Mirrors electron/printing/paperSize.js exactly — kept as a small, separate
// renderer-side copy (rather than requiring the electron/ file directly)
// since the renderer bundle can't `require()` a CommonJS main-process module,
// and this table is tiny enough that duplicating it is simpler than adding
// an IPC round-trip just to read it.
export const PAPER_SIZES = {
  '58mm': { charsPerLine: 32, label: '58mm' },
  '80mm': { charsPerLine: 42, label: '80mm' }
};

export const DEFAULT_PAPER_SIZE = '80mm';

export function charsPerLineFor(paperSize) {
  return (PAPER_SIZES[paperSize] || PAPER_SIZES[DEFAULT_PAPER_SIZE]).charsPerLine;
}

// Barcode/label sizes — mirrors electron/printing/paperSize.js's
// LABEL_SIZES exactly, kept as a separate renderer-side copy for the same
// reason PAPER_SIZES above is (see this file's top comment).
export const LABEL_SIZES = {
  '30x20': { label: '30×20mm' },
  '40x30': { label: '40×30mm' },
  '50x30': { label: '50×30mm' },
  '50x40': { label: '50×40mm' },
  '60x40': { label: '60×40mm' }
};

export const DEFAULT_LABEL_SIZE = '40x30';
