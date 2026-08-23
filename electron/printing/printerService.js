const { createDevice, openDevice, writeDevice, closeDevice, listUSBDevices, listSerialPorts, listWindowsPrinters } = require('./adapters');
const { buildReceiptBuffer, buildTestPrintBuffer } = require('./templates');
const { buildLabelJobBuffer } = require('./labelTemplates');
const { renderLabelPNG } = require('./labelRaster');
const { dimsForLabelSize, DEFAULT_LABEL_SIZE } = require('./paperSize');
const CMD = require('./commands');

/**
 * PrinterService — the ONLY module in this app that talks to a physical
 * receipt printer, over any of four transports (Windows print
 * queue / RAW spooler, direct USB, Network, Serial — see adapters.js).
 * Everything else (main.js's IPC handlers, and through them the renderer
 * via preload.js) goes through the five methods below, exactly as
 * required: the UI never sees a device, a vendor ID, a socket, a COM port,
 * or a Windows printer handle — just sale/items data in, a
 * {success, reason} result out.
 *
 * Adding a new transport later (Bluetooth is the explicitly anticipated
 * one) means: add a `case 'bluetooth'` in adapters.js's createDevice(), add
 * the corresponding `@node-escpos/bluetooth-adapter` dependency, and add a
 * UI option in Settings. Nothing in this file, templates.js, or any of the
 * callers (cashier.js, closeInvoice.js) needs to change.
 *
 * Every public method here always RESOLVES (never rejects/throws) with
 * either { success: true } or { success: false, reason }, matching the
 * contract the rest of the app already relies on (see the old
 * electron/cashDrawer.js and printers:print-invoke callback shape) — a
 * disconnected/misconfigured printer must never crash the app or block a
 * sale that already completed.
 */
class PrinterService {
  /**
   * Opens the given printer, writes the buffer, cuts (already included in
   * the buffer), and closes — the same open/write/close lifecycle for
   * every job, regardless of transport.
   */
  async _sendToPrinter(printerConfig, buffer) {
    if (!printerConfig || !printerConfig.type) {
      return { success: false, reason: 'no-printer-configured' };
    }
    let device;
    try {
      device = createDevice(printerConfig);
      await openDevice(device);
      await writeDevice(device, buffer);
      return { success: true };
    } catch (err) {
      console.error(`[printer] job failed on ${printerConfig.type} printer:`, err.message);
      return { success: false, reason: err.message || String(err) };
    } finally {
      await closeDevice(device);
    }
  }

  /**
   * @param {object} payload - pre-formatted receipt data built by
   *   src/lib/printer.js (labels already translated, numbers already
   *   formatted — see templates.js for the exact shape expected).
   * @param {object} printerConfig - the receipt printer's connection
   *   descriptor, e.g. settings.printer.
   */
  async printReceipt(payload, printerConfig) {
    try {
      const buffer = await buildReceiptBuffer(payload, printerConfig || {});
      return await this._sendToPrinter(printerConfig, buffer);
    } catch (err) {
      return { success: false, reason: err.message || String(err) };
    }
  }

  async testPrint(printerConfig) {
    try {
      const buffer = await buildTestPrintBuffer(printerConfig || {});
      return await this._sendToPrinter(printerConfig, buffer);
    } catch (err) {
      return { success: false, reason: err.message || String(err) };
    }
  }

  /**
   * Opens the cash drawer wired into the given printer's RJ11 drawer-kick
   * port. Reuses the SAME printer connection already used for receipts —
   * the drawer has no connection of its own — and sends the native ESC/POS
   * pulse command directly (no separate spooler workaround, unlike the old
   * electron/cashDrawer.js's RAW-job-by-name approach).
   */
  async openCashDrawer(printerConfig) {
    if (!printerConfig || !printerConfig.type) {
      return { success: false, reason: 'no-printer-configured' };
    }
    let device;
    try {
      device = createDevice(printerConfig);
      await openDevice(device);
      await writeDevice(device, CMD.DRAWER_KICK_COMMAND);
      return { success: true };
    } catch (err) {
      console.error('[printer] cash drawer pulse failed:', err.message);
      return { success: false, reason: err.message || String(err) };
    } finally {
      await closeDevice(device);
    }
  }

  /**
   * Barcode-label printing — kept entirely separate from printReceipt()
   * above (own buffer builder, own job, own `_sendToPrinter` call) so a
   * label print can never interleave with or corrupt a receipt job, and
   * so this always targets the *label* printer's connection (settings.
   * labelPrinter), which is commonly a physically different device from
   * the receipt printer.
   *
   * @param {object} label - see labelRaster.js's buildLabelHTML for the
   *   expected shape (name, barcode, barcodeType, priceText, sku,
   *   showPrice, showSku, align).
   * @param {object} printerConfig - the label printer's connection
   *   descriptor (settings.labelPrinter), including labelSize/density.
   * @param {number} count - how many copies to print (batch printing).
   */
  async printLabels(label, printerConfig, count = 1) {
    try {
      const buffer = await buildLabelJobBuffer(label, printerConfig || {}, count);
      return await this._sendToPrinter(printerConfig, buffer);
    } catch (err) {
      console.error('[printer] label job failed:', err.message);
      return { success: false, reason: err.message || String(err) };
    }
  }

  /** One demo label to the configured label printer — the label-printer
   * equivalent of testPrint() above, for the Settings UI's "Test Print"
   * button next to the label printer's connection fields. */
  async testPrintLabel(printerConfig) {
    const demo = {
      name: 'Test Product',
      barcode: '0000000000000',
      barcodeType: (printerConfig && printerConfig.barcodeType) || 'CODE128',
      priceText: '10.00',
      sku: 'TEST-SKU',
      showPrice: true,
      showSku: true,
      align: (printerConfig && printerConfig.align) || 'center'
    };
    return this.printLabels(demo, printerConfig, 1);
  }

  /**
   * Renders a label to a PNG data URL for the "Print Preview" the product/
   * inventory screen shows before actually sending a batch to the
   * printer — no printer connection needed for this, purely a render.
   */
  async previewLabel(label, labelSize) {
    try {
      const dims = dimsForLabelSize(labelSize || DEFAULT_LABEL_SIZE);
      const png = await renderLabelPNG(label, dims);
      return { success: true, dataUrl: `data:image/png;base64,${png.toString('base64')}` };
    } catch (err) {
      console.error('[printer] label preview failed:', err.message);
      return { success: false, reason: err.message || String(err) };
    }
  }

  /**
   * Device discovery for the Settings UI — Windows print queues, direct
   * USB printers, and Serial ports can all be enumerated; Network printers
   * have no discovery here (the cashier enters host/port directly, usually
   * from the printer's self-test page). 'windows' is the list a normal
   * Windows-installed thermal printer (e.g. "RONGTA 80mm Series Printer")
   * shows up in — see winRawPrint.js and adapters.js's 'windows' case for
   * why that's a different list from 'usb'.
   */
  async listPrinters() {
    const [usb, serial, windows] = await Promise.all([listUSBDevices(), listSerialPorts(), listWindowsPrinters()]);
    return { usb, serial, windows };
  }
}

module.exports = new PrinterService();
