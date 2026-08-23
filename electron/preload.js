const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,

  // A4/report printing (Electron/Chromium print dialog) — separate from
  // thermal (ESC/POS) receipt printing below (see electronAPI.printer).
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  printInvoice: (payload) => ipcRenderer.invoke('printers:print-invoice', payload),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),

  // Thermal (ESC/POS) printing — receipts, cash drawer,
  // and Windows/USB/Serial device discovery. All goes through PrinterService
  // in the main process (see electron/printing/printerService.js); the UI
  // never touches a device, vendor ID, socket, COM port, or Windows printer
  // handle directly. Each call carries the printerConfig for the branch
  // currently in scope (see src/lib/settings.js) since settings here are
  // per-branch, not global.
  printer: {
    listDevices: () => ipcRenderer.invoke('printer:list-devices'),
    printReceipt: (payload, printerConfig) => ipcRenderer.invoke('printer:print-receipt', { payload, printerConfig }),
    openCashDrawer: (printerConfig) => ipcRenderer.invoke('printer:open-cash-drawer', { printerConfig }),
    testPrint: (printerConfig) => ipcRenderer.invoke('printer:test-print', { printerConfig }),

    // Barcode/label printing — separate job/printer from the receipt
    // calls above (see printerService.printLabels). `label` is the shape
    // documented in electron/printing/labelRaster.js (name, barcode,
    // barcodeType, priceText, sku, showPrice, showSku, align).
    printLabels: (label, printerConfig, count) => ipcRenderer.invoke('printer:print-labels', { label, printerConfig, count }),
    testPrintLabel: (printerConfig) => ipcRenderer.invoke('printer:test-print-label', { printerConfig }),
    previewLabel: (label, labelSize) => ipcRenderer.invoke('printer:preview-label', { label, labelSize })
  },

  // window
  setFullscreen: (value) => ipcRenderer.invoke('window:set-fullscreen', value),
  minimize: () => ipcRenderer.invoke('window:minimize'),

  // offline-first local database
  db: {
    exec: (descriptor) => ipcRenderer.invoke('db:exec', descriptor)
  },
  business: {
    execute: (action, payload) => ipcRenderer.invoke('business:execute', { action, payload })
  },

  // background sync (SQLite <-> Supabase)
  sync: {
    setSession: (session) => ipcRenderer.invoke('sync:set-session', session),
    getStatus: () => ipcRenderer.invoke('sync:get-status'),
    forceSync: () => ipcRenderer.invoke('sync:force'),
    reportAuthError: (details) => ipcRenderer.invoke('sync:report-auth-error', details),
    onStatusChange: (callback) => {
      const handler = (event, status) => callback(status);
      ipcRenderer.on('sync:status', handler);
      return () => ipcRenderer.removeListener('sync:status', handler);
    }
  },

  // Local-first authentication and user lifecycle. Cloud provisioning is
  // queued in SQLite and performed by the main-process sync engine.
  auth: {
    loginLocal: (payload) => ipcRenderer.invoke('auth:login-local', payload),
    cacheCredentials: (payload) => ipcRenderer.invoke('auth:cache-credentials', payload),
    getLocalProfile: (id) => ipcRenderer.invoke('auth:get-local-profile', id),
    logoutLocal: () => ipcRenderer.invoke('auth:logout-local')
  },
  users: {
    create: (payload) => ipcRenderer.invoke('users:create-local', payload),
    update: (id, payload) => ipcRenderer.invoke('users:update-local', { id, payload }),
    delete: (id) => ipcRenderer.invoke('users:delete-local', id)
  }
});
