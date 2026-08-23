const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const { APP_ID, USER_DATA_DIR } = require('./config');
const { getDb, getEngine } = require('./db/sqlite');
const { SyncEngine } = require('./sync/engine');
const {
  localLogin,
  cacheRemoteCredentials,
  createLocalUser,
  updateLocalUser,
  deleteLocalUser,
  getLocalProfile
} = require('./auth/localAuth');
const printerService = require('./printing/printerService');
const business = require('./businessOperations');

// Never rely on packageName/productName defaults for storage. This explicit
// path is permanently isolated from previous POS data.
app.setName(USER_DATA_DIR);
app.setPath('userData', path.join(app.getPath('appData'), USER_DATA_DIR));

const isDev = process.env.NODE_ENV === 'development';
const appIconPath = isDev
  ? path.join(__dirname, '../build/icon.ico')
  : path.join(process.resourcesPath, 'icon.ico');

let mainWindow;
let syncEngine;
let activeLocalUserId = null;

if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

function setActiveLocalUser(profile) {
  activeLocalUserId = profile?.id || null;
  try { getEngine().setContext(profile || null); } catch { /* DB initialization reports through normal IPC */ }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    fullscreen: true,
    backgroundColor: '#F7F5F0',
    autoHideMenuBar: true,
    icon: appIconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  Menu.setApplicationMenu(null);

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

app.whenReady().then(() => {
  createMainWindow();

  // Local-first storage: every renderer db call is served by this SQLite
  // file, synced with Supabase in the background (see electron/sync/engine.js).
  let db;
  try {
    db = getDb();
  } catch (err) {
    console.error('[db] FAILED TO INITIALIZE — app will run but nothing will load or sync:', err);
    return;
  }
  try {
    syncEngine = new SyncEngine(db, (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sync:status', status);
      }
    });
    syncEngine.start();
  } catch (err) {
    console.error('[sync] FAILED TO START — offline sync will not work:', err);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (syncEngine) syncEngine.stop();
  if (process.platform !== 'darwin') app.quit();
});

/* -------------------- Fullscreen (always-on kiosk-style cashier view) -------------------- */

ipcMain.handle('window:set-fullscreen', (event, shouldBeFullscreen) => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  mainWindow.setFullScreen(shouldBeFullscreen !== false);
  return true;
});

ipcMain.handle('window:minimize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  // Exiting fullscreen first is required on Windows/Linux — a fullscreen
  // BrowserWindow ignores minimize() outright and just stays put.
  if (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
  mainWindow.minimize();
  return true;
});

/* -------------------- Offline-first local database (SQLite) -------------------- */

ipcMain.handle('db:exec', (event, descriptor) => {
  if (!activeLocalUserId) return { data: null, error: { message: 'not-authenticated' } };
  try {
    const engine = getEngine();
    return engine.execute(descriptor);
  } catch (err) {
    return { data: null, error: { message: err.message } };
  }
});

ipcMain.handle('business:execute', (event, { action, payload } = {}) => {
  if (!activeLocalUserId) return { data: null, error: { message: 'not-authenticated' } };
  try {
    const context = getLocalProfile(getDb(), activeLocalUserId);
    if (!context) return { data: null, error: { message: 'not-authenticated' } };
    const handlers = {
      'sale:create': business.createSale,
      'return:create': business.createReturn,
      'purchase:cancel': business.cancelPurchase,
      'purchase-return:create': business.createPurchaseReturn,
      'customer-payment:create': business.addCustomerPayment,
      'customer:apply-credit': business.applyCustomerAvailableCredit,
      'supplier-payment:create': business.addSupplierPayment,
      'supplier:apply-credit': business.applySupplierAvailableCredit,
      'stock:adjust': business.adjustStock,
      'stock:transfer': business.transferStock,
      'stock:ledger': business.stockLedger,
      'system:hard-delete-all': business.hardDeleteAllBusinessData,
      'repair:create': business.createRepairOrder,
      'repair:start-inspection': business.startRepairInspection,
      'repair:submit-diagnosis': business.submitRepairDiagnosis,
      'repair:record-approval': business.recordRepairApproval,
      'repair:use-parts': business.useRepairParts,
      'repair:add-retail-products': business.addRepairRetailProducts,
      'repair:mark-ready': business.markRepairReady,
      'repair:add-payment': business.addRepairPayment,
      'repair:deliver': business.deliverRepair,
      'repair:cancel': business.cancelRepairOrder,
      'repair:warranty-claim': business.createWarrantyClaim
    };
    const handler = handlers[action];
    if (!handler) return { data: null, error: { message: 'unknown-business-action' } };
    return { data: handler(getDb(), context, payload || {}), error: null };
  } catch (err) {
    return { data: null, error: { message: err.message || String(err) } };
  }
});

/* -------------------- Local authentication and user lifecycle -------------------- */

ipcMain.handle('auth:login-local', (event, payload) => {
  try {
    const profile = localLogin(getDb(), payload || {});
    setActiveLocalUser(profile);
    return { data: profile, error: null };
  } catch (err) {
    return { data: null, error: { message: err.message || 'invalid-credentials' } };
  }
});

ipcMain.handle('auth:cache-credentials', (event, payload) => {
  try {
    const profile = cacheRemoteCredentials(getDb(), payload || {});
    setActiveLocalUser(profile);
    return { data: profile, error: null };
  } catch (err) {
    return { data: null, error: { message: err.message || String(err) } };
  }
});

ipcMain.handle('auth:get-local-profile', (event, userId) => {
  try {
    const profile = getLocalProfile(getDb(), userId);
    if (profile) setActiveLocalUser(profile);
    return { data: profile, error: null };
  }
  catch (err) { return { data: null, error: { message: err.message || String(err) } }; }
});

ipcMain.handle('auth:logout-local', () => {
  setActiveLocalUser(null);
  return true;
});

function userMutationResult(fn) {
  try { return { data: fn(getDb(), activeLocalUserId), error: null }; }
  catch (err) { return { data: null, error: { message: err.message || String(err) } }; }
}

ipcMain.handle('users:create-local', (event, payload) => userMutationResult((db, actorId) => createLocalUser(db, actorId, payload || {})));
ipcMain.handle('users:update-local', (event, { id, payload }) => userMutationResult((db, actorId) => updateLocalUser(db, actorId, id, payload || {})));
ipcMain.handle('users:delete-local', (event, id) => userMutationResult((db, actorId) => deleteLocalUser(db, actorId, id)));

/* -------------------- Background sync (SQLite <-> Supabase) -------------------- */

ipcMain.handle('sync:set-session', async (event, session) => {
  if (syncEngine) await syncEngine.setSession(session);
  return true;
});

ipcMain.handle('sync:get-status', () => {
  if (!syncEngine) return { state: 'offline', online: false, pendingCount: 0 };
  syncEngine.emitStatus();
  return {
    state: syncEngine.syncing ? 'syncing' : syncEngine.online ? 'online' : 'offline',
    online: syncEngine.online,
    pendingCount: syncEngine.countPending()
  };
});

ipcMain.handle('sync:force', () => {
  if (syncEngine) return syncEngine.forceSync();
  return null;
});

ipcMain.handle('sync:report-auth-error', (event, details) => {
  if (syncEngine) syncEngine.reportAuthError(details || {});
  return true;
});

/* -------------------- A4 report/invoice printing (HTML, Chromium) --------------------
 * Generic full-page printing through Electron/Chromium's own print pipeline
 * (webContents.print()) — kept entirely separate from the dedicated ESC/POS
 * thermal-printer path below (electron/printing/). This is for any full-page
 * (A4) document a branch wants to send to a regular Windows/CUPS printer;
 * thermal receipts never go through this path anymore (see
 * PrinterService below) and this path is never used for them.
 */

// Return list of available system (Windows/CUPS) printers.
ipcMain.handle('printers:list', async () => {
  try {
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers;
  } catch (err) {
    return [];
  }
});

// Print an invoice given raw HTML content. Opens a hidden window sized
// for an 80mm thermal roll, loads the HTML, then sends it to the printer.
ipcMain.handle('printers:print-invoice', async (event, { html, printerName, silent }) => {
  return new Promise((resolvePromise) => {
    const printWindow = new BrowserWindow({
      show: false,
      width: 302, // ~80mm at 96dpi
      height: 800,
      webPreferences: { contextIsolation: true }
    });

    const encoded = encodeURIComponent(html);
    printWindow.loadURL(`data:text/html;charset=utf-8,${encoded}`);

    printWindow.webContents.on('did-finish-load', () => {
      const options = {
        silent: silent !== false,
        printBackground: true,
        margins: { marginType: 'none' },
        deviceName: printerName || undefined,
        pageSize: { width: 80000, height: 297000 } // microns, 80mm wide receipt
      };

      printWindow.webContents.print(options, (success, reason) => {
        printWindow.close();
        resolvePromise({ success, reason: reason || null });
      });
    });
  });
});

ipcMain.handle('app:get-version', () => app.getVersion());

/* -------------------- Thermal printing (ESC/POS) --------------------
 * Receipts, the cash drawer pulse, and printer/device
 * discovery all go through PrinterService (electron/printing/) — a
 * dedicated ESC/POS implementation over Windows-RAW/USB/Network/Serial,
 * entirely independent of the A4/Chromium printing above. Every handler
 * always resolves (never rejects) with { success, reason } so a
 * disconnected or misconfigured printer degrades gracefully instead of
 * breaking a sale that already completed.
 *
 * Unlike POS System (single global store, one settings file), V2 is
 * multi-branch: each branch has its own receipt printer
 * connection, persisted as JSON on that branch's row (see
 * src/lib/settings.js). Rather than have the main process re-derive
 * "which branch is active" on every print (it has no notion of the
 * renderer's currently-selected branch), the renderer passes the already-
 * resolved printerConfig for the correct branch with every call — it
 * already holds that value via getSettings(branchId).
 */

ipcMain.handle('printer:list-devices', async () => {
  return printerService.listPrinters();
});

ipcMain.handle('printer:print-receipt', async (event, { payload, printerConfig }) => {
  return printerService.printReceipt(payload, printerConfig);
});

ipcMain.handle('printer:open-cash-drawer', async (event, { printerConfig }) => {
  return printerService.openCashDrawer(printerConfig);
});

// printerConfig here may be a not-yet-saved connection straight from the
// Settings form — lets the cashier/manager verify a printer before
// committing to it, same as POS System's per-role Test Print.
ipcMain.handle('printer:test-print', async (event, { printerConfig }) => {
  return printerService.testPrint(printerConfig);
});

// Barcode label printing (separate printer/job from the receipt handlers
// above — see printerService.printLabels's doc comment). listPrinters()
// above is reused as-is for the label printer's device picker in Settings,
// since discovery is generic (Windows/USB/Serial transports), not tied to
// which printer role is being configured.
ipcMain.handle('printer:print-labels', async (event, { label, printerConfig, count }) => {
  return printerService.printLabels(label, printerConfig, count);
});

ipcMain.handle('printer:test-print-label', async (event, { printerConfig }) => {
  return printerService.testPrintLabel(printerConfig);
});

ipcMain.handle('printer:preview-label', async (event, { label, labelSize }) => {
  return printerService.previewLabel(label, labelSize);
});
