/**
 * Raw ESC/POS command bytes.
 *
 * These are the standard, printer-agnostic ESC/POS control sequences that
 * essentially every ESC/POS-compatible thermal printer (Epson, Rongta,
 * XPrinter, HPRT, GPrinter, and the countless Epson-clone boards) implements
 * the same way. Keeping them as plain byte buffers here — instead of hidden
 * inside a third-party chain-API's internals — means:
 *   1. We know EXACTLY what bytes reach the printer (important for the
 *      drawer pulse, which was already hand-tuned for the Rongta RP350 /
 *      Deluxe 405A combo — see DRAWER_KICK_COMMAND below).
 *   2. Nothing here depends on a specific version of @node-escpos/core's
 *      chain-API behaving a particular way — only on the printer
 *      understanding ESC/POS, which is the actual compatibility target.
 *
 * Reference: Epson ESC/POS Command Reference (the de-facto spec every one
 * of the printer brands listed above implements a subset of).
 */

const ESC = 0x1b;
const GS = 0x1d;

const CMD = {
  // Reset the printer to its power-on default state. Always sent first so a
  // previous job's alignment/bold/size state can never bleed into this one.
  INIT: Buffer.from([ESC, 0x40]),

  ALIGN_LEFT: Buffer.from([ESC, 0x61, 0x00]),
  ALIGN_CENTER: Buffer.from([ESC, 0x61, 0x01]),
  ALIGN_RIGHT: Buffer.from([ESC, 0x61, 0x02]),

  BOLD_ON: Buffer.from([ESC, 0x45, 0x01]),
  BOLD_OFF: Buffer.from([ESC, 0x45, 0x00]),

  UNDERLINE_ON: Buffer.from([ESC, 0x2d, 0x01]),
  UNDERLINE_OFF: Buffer.from([ESC, 0x2d, 0x00]),

  // GS ! n — character size. n's low nibble = width multiplier - 1, high
  // nibble = height multiplier - 1 (both 0-7). 0x00 = normal 1x1.
  size: (width, height) => {
    const w = Math.min(7, Math.max(0, width - 1));
    const h = Math.min(7, Math.max(0, height - 1));
    return Buffer.from([GS, 0x21, (w << 4) | h]);
  },
  SIZE_NORMAL: Buffer.from([GS, 0x21, 0x00]),

  LF: Buffer.from([0x0a]),
  feed: (lines = 1) => Buffer.from([ESC, 0x64, Math.min(255, Math.max(0, lines))]),

  // GS V — paper cut. m=0x00 full cut, m=0x01 partial cut. Partial is safer
  // as a default: it works identically to a full cut on printers with an
  // auto-cutter, but on the (still common) manual-tear thermal printers a
  // "full cut" command is simply ignored rather than erroring, so partial
  // is the more broadly compatible choice.
  CUT_PARTIAL: Buffer.from([GS, 0x56, 0x01]),
  CUT_FULL: Buffer.from([GS, 0x56, 0x00]),

  // ESC p m t1 t2 — real-time drawer-kick pulse, sent out the printer's
  // RJ11 drawer-kick port. These exact values (pin 2, 25 * 2ms on, 250 *
  // 2ms off) are unchanged from the previously-validated
  // electron/cashDrawer.js and match Rongta's own ESC/POS documentation for
  // the RP350 + Deluxe 405A pairing this app was built against, and are
  // safe generic defaults for virtually any RJ11 kick-out drawer.
  drawerPulse: (pin = 0, onMs = 50, offMs = 500) =>
    Buffer.from([ESC, 0x70, pin === 5 ? 0x01 : 0x00, Math.round(onMs / 2) & 0xff, Math.round(offMs / 2) & 0xff]),

  // GS v 0 — raster bit image. Used for the store logo / social barcodes.
  // m=0 normal density. xL/xH = bytes per row (width/8), yL/yH = row count.
  raster: (widthBytes, height) => {
    const xL = widthBytes & 0xff;
    const xH = (widthBytes >> 8) & 0xff;
    const yL = height & 0xff;
    const yH = (height >> 8) & 0xff;
    return Buffer.from([GS, 0x76, 0x30, 0x00, xL, xH, yL, yH]);
  }
};

// Standard drawer-kick pulse on pin 2 (the default/most common RJ11 pin),
// timing matched to the previously-validated Rongta RP350 configuration.
CMD.DRAWER_KICK_COMMAND = CMD.drawerPulse(0, 50, 500);

module.exports = CMD;
