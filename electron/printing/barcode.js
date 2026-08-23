/**
 * Pure-JS symbology encoders for barcode labels — CODE128 (subset B) and
 * CODE39. No barcode-generation package is added as a dependency: each
 * encoder below is just the published ISO/IEC bar/space width table for
 * that symbology, turned into a sequence of module widths. labelRaster.js
 * turns that sequence into plain black/white <div> bars in an HTML label,
 * which is then rasterized through the exact same Electron-BrowserWindow-
 * screenshot → ESC/POS-image pipeline this app already uses for the store
 * logo and Arabic receipt text (see raster.js). Rendering the barcode as
 * part of that same image (rather than sending a native ESC/POS barcode
 * command like GS k) means it works identically on any ESC/POS-compatible
 * printer regardless of which native symbologies its firmware supports,
 * and lets one label combine the bars with the product name/price/SKU in
 * a single print pass.
 *
 * CODE128 is the default/primary symbology per spec; CODE39 is offered as
 * the alternative. Both tables below are the standard, widely-published
 * technical bar-width tables for these symbologies (not creative content —
 * purely numeric/geometric data every barcode library implements the same
 * way). As with the Arabic raster path in raster.js, this has not been
 * verified against a physical scanner — run a real test label after
 * deploying and confirm it scans before relying on it in production.
 */

// ---------------------------------------------------------------------
// CODE128 (subset B: ASCII 32–126, one byte per printable character)
// ---------------------------------------------------------------------

// Index = symbol value (0-102 = character values, 103/104/105 = Start
// A/B/C, 106 = Stop). Each entry is the sequence of 6 alternating
// bar/space module widths (7 for the Stop pattern, which has an extra
// terminating bar) that make up that symbol, always starting on a bar.
const CODE128_PATTERNS = [
  [2, 1, 2, 2, 2, 2], [2, 2, 2, 1, 2, 2], [2, 2, 2, 2, 2, 1], [1, 2, 1, 2, 2, 3],
  [1, 2, 1, 3, 2, 2], [1, 3, 1, 2, 2, 2], [1, 2, 2, 1, 2, 3], [1, 2, 2, 3, 2, 1],
  [1, 3, 2, 2, 1, 2], [2, 2, 1, 2, 1, 3], [2, 2, 1, 3, 1, 2], [2, 3, 1, 2, 1, 2],
  [1, 1, 2, 2, 3, 2], [1, 2, 2, 1, 3, 2], [1, 2, 2, 2, 3, 1], [1, 1, 3, 2, 2, 2],
  [1, 2, 3, 1, 2, 2], [1, 2, 3, 2, 2, 1], [2, 2, 3, 2, 1, 1], [2, 2, 1, 1, 3, 2],
  [2, 2, 1, 2, 3, 1], [2, 1, 3, 2, 1, 2], [2, 2, 3, 1, 1, 2], [3, 1, 2, 1, 3, 1],
  [3, 1, 1, 2, 2, 2], [3, 2, 1, 1, 2, 2], [3, 2, 1, 2, 2, 1], [3, 1, 2, 2, 1, 2],
  [3, 2, 2, 1, 1, 2], [3, 2, 2, 2, 1, 1], [2, 1, 2, 1, 2, 3], [2, 1, 2, 3, 2, 1],
  [2, 3, 2, 1, 2, 1], [1, 1, 1, 3, 2, 3], [1, 3, 1, 1, 2, 3], [1, 3, 1, 3, 2, 1],
  [1, 1, 2, 3, 1, 3], [1, 3, 2, 1, 1, 3], [1, 3, 2, 3, 1, 1], [2, 1, 1, 3, 1, 3],
  [2, 3, 1, 1, 1, 3], [2, 3, 1, 3, 1, 1], [1, 1, 2, 1, 3, 3], [1, 1, 2, 3, 3, 1],
  [1, 3, 2, 1, 3, 1], [1, 1, 3, 1, 2, 3], [1, 1, 3, 3, 2, 1], [1, 3, 3, 1, 2, 1],
  [3, 1, 3, 1, 2, 1], [2, 1, 1, 3, 3, 1], [2, 3, 1, 1, 3, 1], [2, 1, 3, 1, 1, 3],
  [2, 1, 3, 3, 1, 1], [2, 1, 3, 1, 3, 1], [3, 1, 1, 1, 2, 3], [3, 1, 1, 3, 2, 1],
  [3, 3, 1, 1, 2, 1], [3, 1, 2, 1, 1, 3], [3, 1, 2, 3, 1, 1], [3, 3, 2, 1, 1, 1],
  [3, 1, 4, 1, 1, 1], [2, 2, 1, 4, 1, 1], [4, 3, 1, 1, 1, 1], [1, 1, 1, 2, 2, 4],
  [1, 1, 1, 4, 2, 2], [1, 2, 1, 1, 2, 4], [1, 2, 1, 4, 2, 1], [1, 4, 1, 1, 2, 2],
  [1, 4, 1, 2, 2, 1], [1, 1, 2, 2, 1, 4], [1, 1, 2, 4, 1, 2], [1, 2, 2, 1, 1, 4],
  [1, 2, 2, 4, 1, 1], [1, 4, 2, 1, 1, 2], [1, 4, 2, 2, 1, 1], [2, 4, 1, 2, 1, 1],
  [2, 2, 1, 1, 1, 4], [4, 1, 3, 1, 1, 1], [2, 4, 1, 1, 1, 2], [1, 3, 4, 1, 1, 1],
  [1, 1, 1, 2, 4, 2], [1, 2, 1, 1, 4, 2], [1, 2, 1, 2, 4, 1], [1, 1, 4, 2, 1, 2],
  [1, 2, 4, 1, 1, 2], [1, 2, 4, 2, 1, 1], [4, 1, 1, 2, 1, 2], [4, 2, 1, 1, 1, 2],
  [4, 2, 1, 2, 1, 1], [2, 1, 2, 1, 4, 1], [2, 1, 4, 1, 2, 1], [4, 1, 2, 1, 2, 1],
  [1, 1, 1, 1, 4, 3], [1, 1, 1, 3, 4, 1], [1, 3, 1, 1, 4, 1], [1, 1, 4, 1, 1, 3],
  [1, 1, 4, 3, 1, 1], [4, 1, 1, 1, 1, 3], [4, 1, 1, 3, 1, 1], [1, 1, 3, 1, 4, 1],
  [1, 1, 4, 1, 3, 1], [3, 1, 1, 1, 4, 1], [4, 1, 1, 1, 3, 1], [2, 1, 1, 4, 1, 2],
  [2, 1, 1, 2, 1, 4], [2, 1, 1, 2, 3, 2] // values 101,102
];
// Start A/B/C and Stop (values 103-106) each need their own pattern —
// assigned explicitly by index rather than continuing the literal above,
// so these four safety-critical entries (the only ones encodeCode128()
// below actually reads besides the character values) are unambiguous to
// audit against the published table on their own line.
CODE128_PATTERNS[103] = [2, 1, 1, 4, 1, 2]; // Start A
CODE128_PATTERNS[104] = [2, 1, 1, 2, 1, 4]; // Start B — the only start code this encoder uses
CODE128_PATTERNS[105] = [2, 1, 1, 2, 3, 2]; // Start C
CODE128_PATTERNS[106] = [2, 3, 3, 1, 1, 1, 2]; // Stop (7 widths — extra terminating bar)

const START_B = 104;
const STOP = 106;

/**
 * Encodes ASCII text (32–126) as CODE128 subset B. Returns { type, bars }
 * where bars is an ordered array of { width, black } module descriptors,
 * always starting with a black bar (the quiet-zone margin is added by the
 * caller at render time, not here).
 */
function encodeCode128(text) {
  const str = String(text ?? '');
  if (!str.length) throw new Error('empty-barcode-value');
  const values = [START_B];
  for (const ch of str) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) throw new Error(`unsupported-character-for-code128: ${ch}`);
    values.push(code - 32);
  }
  let checksum = values[0];
  for (let i = 1; i < values.length; i++) checksum += values[i] * i;
  checksum %= 103;
  values.push(checksum, STOP);

  const bars = [];
  let black = true;
  for (const value of values) {
    const pattern = CODE128_PATTERNS[value];
    for (const width of pattern) {
      bars.push({ width, black });
      black = !black;
    }
  }
  return { type: 'CODE128', bars };
}

// ---------------------------------------------------------------------
// CODE39 (digits, uppercase letters, and a handful of symbols)
// ---------------------------------------------------------------------

// Each character is 5 bars + 4 spaces (9 elements); 'W' = wide module,
// 'N' = narrow module. '*' is the mandatory start/stop character.
const CODE39_PATTERNS = {
  '0': 'NNNWWNWNN', '1': 'WNNWNNNNW', '2': 'NNWWNNNNW', '3': 'WNWWNNNNN',
  '4': 'NNNWWNNNW', '5': 'WNNWWNNNN', '6': 'NNWWWNNNN', '7': 'NNNWNNWNW',
  '8': 'WNNWNNWNN', '9': 'NNWWNNWNN', A: 'WNNNNWNNW', B: 'NNWNNWNNW',
  C: 'WNWNNWNNN', D: 'NNNNWWNNW', E: 'WNNNWWNNN', F: 'NNWNWWNNN',
  G: 'NNNNNWWNW', H: 'WNNNNWWNN', I: 'NNWNNWWNN', J: 'NNNNWWWNN',
  K: 'WNNNNNNWW', L: 'NNWNNNNWW', M: 'WNWNNNNWN', N: 'NNNNWNNWW',
  O: 'WNNNWNNWN', P: 'NNWNWNNWN', Q: 'NNNNNNWWW', R: 'WNNNNNWWN',
  S: 'NNWNNNWWN', T: 'NNNNWNWWN', U: 'WWNNNNNNW', V: 'NWWNNNNNW',
  W: 'WWWNNNNNN', X: 'NWNNWNNNW', Y: 'WWNNWNNNN', Z: 'NWWNWNNNN',
  '-': 'NWNNNNWNW', '.': 'WWNNNNWNN', ' ': 'NWWNNNWNN', '$': 'NWNWNWNNN',
  '/': 'NWNWNNNWN', '+': 'NWNNNWNWN', '%': 'NNNWNWNWN', '*': 'NWNNWNWNN'
};

/**
 * Encodes text as CODE39. Lowercase letters are upper-cased and any
 * character outside the supported set is rejected — callers should stick
 * to digits/uppercase letters/dashes for values meant to be printed as
 * CODE39 (CODE128, which accepts any printable ASCII, has no such limit).
 */
function encodeCode39(text) {
  const str = String(text ?? '').toUpperCase();
  if (!str.length) throw new Error('empty-barcode-value');
  const chars = ['*', ...str.split(''), '*'];
  const bars = [];
  let first = true;
  for (const ch of chars) {
    const pattern = CODE39_PATTERNS[ch];
    if (!pattern) throw new Error(`unsupported-character-for-code39: ${ch}`);
    if (!first) bars.push({ width: 1, black: false }); // narrow inter-character gap
    first = false;
    let black = true;
    for (const unit of pattern) {
      bars.push({ width: unit === 'W' ? 3 : 1, black });
      black = !black;
    }
  }
  return { type: 'CODE39', bars };
}

function encodeBarcode(text, type = 'CODE128') {
  return type === 'CODE39' ? encodeCode39(text) : encodeCode128(text);
}

module.exports = { encodeBarcode, encodeCode128, encodeCode39 };
