const iconv = require('iconv-lite');
const CMD = require('./commands');
const { renderTextRaster } = require('./raster');

// Arabic Unicode block. Auto-detecting per line lets a single receipt safely mix
// Arabic labels with Latin numbers/prices without the caller having to
// track codepage switches manually.
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F]/;

/**
 * Encodes a line of text into the printer's active codepage.
 *
 * Most cheap ESC/POS clone boards sold in the MENA region (Rongta,
 * XPrinter, HPRT, GPrinter and their Epson-clone peers included) ship with
 * PC864 (Arabic) built into their character ROM alongside the default
 * PC437 (US/Latin) table, selected with ESC t n. This is the standard,
 * broadly-supported way to print Arabic on ESC/POS hardware WITHOUT
 * rendering text to a bitmap first — bitmap-per-line would work on any
 * printer regardless of ROM, but is dramatically slower and is only worth
 * falling back to for a printer that genuinely lacks an Arabic table.
 *
 * Table index for PC864 is 22 (0x16) — confirmed against Rongta's own
 * published ESC/POS command set (the RP350 shares its command set/table
 * numbering with the rest of Rongta's receipt-printer line, e.g. the "02N
 * Series" reference: id 22 = "CP864 [Arabic]", id 27 = "CP720 [Arabic]" —
 * a *different* Arabic page — and id 28 is CP855/Cyrillic, not Arabic at
 * all). 13 is a reserved/unused id in Rongta's table, so sending it was a
 * silent no-op — that was the FIRST bug here, and this escT id is correct.
 *
 * IT WASN'T ENOUGH, THOUGH. Even with the right table selected on the
 * printer side, iconv-lite (the library actually doing the byte encoding
 * below) turned out not to support cp864 the way this design assumed:
 * its generated cp864 table only contains Arabic PRESENTATION-FORM glyphs
 * (pre-shaped initial/medial/final/isolated forms), not the plain Arabic
 * Unicode letters this app's data actually uses (customer names, product
 * names, etc.). Encoding plain Arabic through iconv-lite's cp864 was
 * verified to turn 240 of the 256 Arabic-block characters into literal
 * '?' — i.e. almost all real-world Arabic text. So even a perfectly
 * correct ESC t table id could never have fixed the "؟؟؟ instead of
 * Arabic" symptom by itself; the encoding step upstream of it was the
 * actual failure. Arabic lines are now rendered as a bitmap instead (see
 * `renderTextRaster` in raster.js) — CODEPAGES.cp864 below is kept only
 * for `forcedCodepage`, i.e. an explicit opt-out back to (best-effort,
 * still-lossy) text mode for anyone who wants the old faster-but-lossier
 * behavior.
 */
const CODEPAGES = {
  cp437: { escT: 0x00, iconv: 'cp437' },
  cp864: { escT: 0x16, iconv: 'cp864' } // PC864 (Arabic), table 22 on Rongta printers (incl. RP350)
};

function pageFor(text, override) {
  if (override && CODEPAGES[override]) return CODEPAGES[override];
  return ARABIC_RE.test(text) ? CODEPAGES.cp864 : CODEPAGES.cp437;
}

class ReceiptBuilder {
  /**
   * @param {object} opts
   * @param {number} opts.charsPerLine - fixed-width character columns for
   *   the printer's active font (42 for font A on an 80mm roll, the
   *   standard default this app has always targeted; 32 for a 58mm roll).
   * @param {string} [opts.codepage] - force a single codepage ('cp437' |
   *   'cp864') instead of the automatic per-line Arabic/Latin detection.
   */
  constructor({ charsPerLine = 42, codepage = null, rasterWidthPx = null } = {}) {
    this.charsPerLine = charsPerLine;
    this.forcedCodepage = codepage;
    // ~13.7 dots/char is the standard font-A ratio for an 80mm/203dpi head
    // at 42 columns (576 dots / 42 ≈ 13.7); scales proportionally for
    // narrower rolls (e.g. 32 cols / 58mm → ~384 dots). Override via
    // printerConfig.rasterWidthPx if a real Test Print shows Arabic lines
    // printing narrower/wider than the Latin text lines on the same
    // receipt — see raster.js's renderTextRaster doc comment.
    this.rasterWidthPx = rasterWidthPx || Math.round(charsPerLine * 13.7);
    this.chunks = [CMD.INIT];
    this._activePage = null;
    this._align = 'left';
    this._bold = false;
  }

  _selectCodepage(text) {
    const page = pageFor(text, this.forcedCodepage);
    if (this._activePage !== page.iconv) {
      this.chunks.push(Buffer.from([0x1b, 0x74, page.escT]));
      this._activePage = page.iconv;
    }
    return page;
  }

  raw(buffer) {
    this.chunks.push(buffer);
    return this;
  }

  align(pos) {
    this._align = pos === 'center' ? 'center' : pos === 'right' ? 'right' : 'left';
    this.chunks.push(pos === 'center' ? CMD.ALIGN_CENTER : pos === 'right' ? CMD.ALIGN_RIGHT : CMD.ALIGN_LEFT);
    return this;
  }

  bold(on) {
    this._bold = !!on;
    this.chunks.push(on ? CMD.BOLD_ON : CMD.BOLD_OFF);
    return this;
  }

  size(width = 1, height = 1) {
    this.chunks.push(width === 1 && height === 1 ? CMD.SIZE_NORMAL : CMD.size(width, height));
    return this;
  }

  // Plain text line, newline-terminated. Arabic lines are rendered as a
  // bitmap (see raster.js's renderTextRaster) since iconv-lite's cp864
  // text encoding can't reliably represent plain Arabic — see the
  // CODEPAGES comment above. Non-Arabic lines keep the fast CP437 text
  // path unchanged. `codepage` in the constructor forces plain text mode
  // for BOTH cases (opt-out of rasterizing, e.g. for speed testing).
  line(text = '') {
    const str = String(text);
    if (!this.forcedCodepage && ARABIC_RE.test(str)) {
      const alignNow = this._align;
      const boldNow = this._bold;
      const widthDots = this.rasterWidthPx;
      const job = renderTextRaster(str, { widthDots, align: alignNow, bold: boldNow }).then((buf) => {
        if (buf) return buf;
        // Rasterization itself failed (e.g. ran outside Electron's main
        // process, or before app-ready) — fall back to best-effort CP864
        // text rather than dropping the line entirely. This will still
        // show '?' for most characters (see CODEPAGES comment) but is
        // strictly better than silently losing the line.
        const escSel = Buffer.from([0x1b, 0x74, CODEPAGES.cp864.escT]);
        return Buffer.concat([escSel, iconv.encode(str, CODEPAGES.cp864.iconv), CMD.LF]);
      });
      this.chunks.push(job);
      // A rasterized line changes the printer's internal state in ways
      // the next plain-text line shouldn't inherit (e.g. some firmwares
      // reset the active codepage after a raster command) — force the
      // next non-Arabic line to reselect its codepage rather than trust
      // the stale cache.
      this._activePage = null;
      return this;
    }
    const page = this._selectCodepage(str);
    this.chunks.push(iconv.encode(str, page.iconv));
    this.chunks.push(CMD.LF);
    return this;
  }

  blank(n = 1) {
    for (let i = 0; i < n; i++) this.chunks.push(CMD.LF);
    return this;
  }

  hr(char = '-') {
    return this.line(char.repeat(this.charsPerLine));
  }

  // A "label: value" row where the value is right-aligned on the same
  // line — the fixed-width equivalent of the HTML receipt's
  // `.meta-row { justify-content: space-between }`.
  kv(label, value) {
    const l = String(label);
    const v = String(value);
    const pad = Math.max(1, this.charsPerLine - l.length - v.length);
    return this.line(l + ' '.repeat(pad) + v);
  }

  // Fixed-width multi-column row (item table). `cols` is
  // [{ text, width, align }] where width is a fraction of charsPerLine
  // (mirrors the shape of @node-escpos/core's tableCustom() so swapping
  // renderers later needs no data-shape changes elsewhere).
  row(cols) {
    const total = this.charsPerLine;
    let line = '';
    let used = 0;
    cols.forEach((col, idx) => {
      const isLast = idx === cols.length - 1;
      const width = isLast ? total - used : Math.max(1, Math.round(col.width * total));
      used += width;
      let cell = String(col.text ?? '');
      if (cell.length > width) cell = cell.slice(0, Math.max(0, width - 1)) + '\u2026';
      const gap = width - cell.length;
      if (col.align === 'right') cell = ' '.repeat(gap) + cell;
      else if (col.align === 'center') cell = ' '.repeat(Math.floor(gap / 2)) + cell + ' '.repeat(Math.ceil(gap / 2));
      else cell = cell + ' '.repeat(gap);
      line += cell;
    });
    return this.line(line);
  }

  feed(lines = 1) {
    this.chunks.push(CMD.feed(lines));
    return this;
  }

  cut(partial = true) {
    this.chunks.push(partial ? CMD.CUT_PARTIAL : CMD.CUT_FULL);
    return this;
  }

  // Async because Arabic lines push a Promise<Buffer> (the raster render)
  // onto `chunks` instead of a plain Buffer — Promise.all resolves those
  // in place while leaving already-plain Buffers untouched, so callers
  // (templates.js) just need `await` where they used to call this
  // synchronously.
  async toBuffer() {
    const resolved = await Promise.all(this.chunks);
    return Buffer.concat(resolved);
  }
}

module.exports = { ReceiptBuilder, CODEPAGES };
