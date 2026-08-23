/**
 * Transport layer: turns a printer "connection descriptor" (saved in
 * settings — see src/lib/settings.js) into an opened, writable ESC/POS
 * device, using the @node-escpos adapter packages.
 *
 * A connection descriptor looks like:
 *   { type: 'windows', printerName }             // Windows print queue, RAW passthrough
 *   { type: 'usb',     vendorId, productId }      // direct libusb (no Windows driver bound)
 *   { type: 'network', host, port }
 *   { type: 'serial',  path, baudRate }
 *
 * 'windows' and 'usb' are deliberately BOTH kept as separate USB-adjacent
 * transports: 'usb' talks to the printer directly over libusb and only
 * works when no Windows driver owns the device (or a WinUSB/libusb driver
 * like Zadig installs is bound instead); 'windows' targets a printer
 * that's installed normally through its manufacturer's Windows driver and
 * shows up as an ordinary print queue (e.g. "RONGTA 80mm Series Printer")
 * — see winRawPrint.js for why that needs an entirely different mechanism.
 * A normal Windows-installed thermal printer should use 'windows'; 'usb'
 * remains for direct/driverless setups.
 *
 * This is the ONLY module that knows about @node-escpos's package layout
 * (and, for 'windows', about winRawPrint.js). Everything above it
 * (printerService.js) just calls openDevice()/writeDevice()/closeDevice()
 * and doesn't care whether the printer is plugged into USB, sitting on the
 * network, wired via RS-232, or a Windows print queue — which is exactly
 * what makes adding Bluetooth later (requirement 10) a matter of adding
 * one more `case` here plus a `@node-escpos/bluetooth-adapter` dependency,
 * nothing else.
 *
 * NOTE on package names: the current, actively-maintained release of this
 * library ships its transports as `@node-escpos/usb-adapter`,
 * `@node-escpos/network-adapter` and `@node-escpos/serialport-adapter`
 * (core: `@node-escpos/core`). Earlier/alternate layouts used shorter names
 * like `@node-escpos/usb` — if package.json ever needs to pin to a
 * different published layout, only the requires below need to change.
 *
 * USB and Serial both depend on native modules (libusb / serialport) and
 * must go through `electron-rebuild` (see package.json's postinstall),
 * exactly like better-sqlite3 already does in this project. Network needs
 * nothing native at all — it's a plain TCP socket to port 9100.
 */

const { listWindowsPrinters, printWindowsRaw } = require('./winRawPrint');

let USBAdapter = null;
let NetworkAdapter = null;
let SerialAdapter = null;

function loadUSB() {
  if (USBAdapter) return USBAdapter;
  try {
    USBAdapter = require('@node-escpos/usb-adapter');
  } catch (err) {
    throw new Error(`usb-adapter-unavailable: ${err.message}`);
  }
  return USBAdapter;
}

function loadNetwork() {
  if (NetworkAdapter) return NetworkAdapter;
  try {
    NetworkAdapter = require('@node-escpos/network-adapter');
  } catch (err) {
    throw new Error(`network-adapter-unavailable: ${err.message}`);
  }
  return NetworkAdapter;
}

function loadSerial() {
  if (SerialAdapter) return SerialAdapter;
  try {
    SerialAdapter = require('@node-escpos/serialport-adapter');
  } catch (err) {
    throw new Error(`serialport-adapter-unavailable: ${err.message}`);
  }
  return SerialAdapter;
}

// Each @node-escpos adapter package exports either the class directly or
// as `.default` depending on how it was built (CJS/ESM interop) — this
// normalizes both so `new Ctor(...)` always works regardless of which
// published shape a given version uses.
function resolveCtor(mod) {
  return typeof mod === 'function' ? mod : mod.default || mod.USB || mod.Network || mod.SerialPort || mod;
}

/**
 * Creates (but does not open) a device for the given connection descriptor.
 */
function createDevice(config) {
  if (!config || !config.type) {
    throw new Error('no-printer-configured');
  }

  switch (config.type) {
    case 'windows': {
      // A normal Windows-installed printer queue (Control Panel > Devices
      // and Printers) selected by name — e.g. "RONGTA 80mm Series
      // Printer". No native handle to open here; the marker object below
      // is just enough for openDevice/writeDevice/closeDevice (below) to
      // recognize this transport and route the whole job through
      // winRawPrint.js's RAW-spooler passthrough instead of a libusb/
      // network/serial connection. See winRawPrint.js for why this
      // transport exists alongside 'usb'.
      if (!config.printerName) throw new Error('windows-printer-name-required');
      return { __transport: 'windows', printerName: config.printerName };
    }
    case 'usb': {
      const Ctor = resolveCtor(loadUSB());
      // vendorId/productId are optional — omitting both makes the adapter
      // fall back to "first ESC/POS-class USB printer found", which is a
      // reasonable default for a single-printer setup and mirrors how the
      // old deviceName-less "system default printer" fallback used to work.
      if (config.vendorId && config.productId) {
        return new Ctor(Number(config.vendorId), Number(config.productId));
      }
      return new Ctor();
    }
    case 'network': {
      const Ctor = resolveCtor(loadNetwork());
      if (!config.host) throw new Error('network-host-required');
      return new Ctor(config.host, Number(config.port) || 9100, { timeout: Number(config.timeout) || 5000 });
    }
    case 'serial': {
      const Ctor = resolveCtor(loadSerial());
      if (!config.path) throw new Error('serial-path-required');
      return new Ctor(config.path, { baudRate: Number(config.baudRate) || 9600 });
    }
    default:
      throw new Error(`unsupported-printer-type: ${config.type}`);
  }
}

// The @node-escpos adapters use a uniform callback-based
// open(cb)/write(data, cb)/close(cb) interface (this is the actual contract
// PrinterService relies on — see class-level comment in printerService.js).
// Wrapping each in a Promise keeps the rest of the codebase async/await.
function openDevice(device) {
  // Windows RAW-spooler jobs have no persistent handle to open ahead of
  // time (see writeDevice below) — StartDocPrinter/EndDocPrinter bracket
  // the whole job in a single call.
  if (device && device.__transport === 'windows') return Promise.resolve(device);
  return new Promise((resolve, reject) => {
    try {
      device.open((err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(device)));
    } catch (err) {
      reject(err);
    }
  });
}

function writeDevice(device, buffer) {
  if (device && device.__transport === 'windows') {
    return printWindowsRaw(device.printerName, buffer);
  }
  return new Promise((resolve, reject) => {
    try {
      device.write(buffer, (err) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()));
    } catch (err) {
      reject(err);
    }
  });
}

function closeDevice(device) {
  if (!device || device.__transport === 'windows') return Promise.resolve();
  return new Promise((resolve) => {
    try {
      device.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * Best-effort discovery, used by the Settings UI to populate dropdowns
 * instead of asking the cashier to hand-type vendor/product IDs or COM
 * ports. Network printers have no discovery protocol here — the user
 * enters host/port directly (a QR/self-test page on the printer usually
 * prints its IP).
 */
async function listUSBDevices() {
  try {
    const Ctor = resolveCtor(loadUSB());
    if (typeof Ctor.findPrinter === 'function') {
      const devices = Ctor.findPrinter() || [];
      return devices.map((d) => ({
        vendorId: d.deviceDescriptor?.idVendor,
        productId: d.deviceDescriptor?.idProduct,
        label: `USB ${(d.deviceDescriptor?.idVendor || 0).toString(16)}:${(d.deviceDescriptor?.idProduct || 0).toString(16)}`
      }));
    }
    return [];
  } catch (err) {
    console.error('[printing] USB device discovery failed:', err.message);
    return [];
  }
}

async function listSerialPorts() {
  try {
    // serialport (a dependency of @node-escpos/serialport-adapter) exposes
    // its own port-listing helper; require it directly so discovery works
    // even before a printer has been configured.
    const { SerialPort } = require('serialport');
    const ports = await SerialPort.list();
    return ports.map((p) => ({ path: p.path, label: `${p.path}${p.manufacturer ? ` (${p.manufacturer})` : ''}` }));
  } catch (err) {
    console.error('[printing] Serial port discovery failed:', err.message);
    return [];
  }
}

module.exports = { createDevice, openDevice, writeDevice, closeDevice, listUSBDevices, listSerialPorts, listWindowsPrinters };
