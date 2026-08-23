const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dbPath = process.argv[2];
if (!dbPath) throw new Error('database path is required');
const backupDir = path.join(__dirname, '..', 'incident-backup', '20260815-sync-timestamp-repair');
fs.mkdirSync(backupDir, { recursive: true });
const db = new Database(dbPath, { timeout: 10000 });
const backupPath = path.join(backupDir, 'pos-local.db');
db.backup(backupPath).then(() => {
  const tables = ['branches','profiles','categories','products','customers','sales','sale_items','sale_returns','sale_return_items','purchase_returns','purchase_return_items','invoices','inventory_movements','transactions','employees','employee_branch_rates','employee_transactions','stock_transfers','suppliers','purchases','purchase_items','supplier_payments','cash_shifts','cash_movements','customer_payments','customer_payment_allocations'];
  const repaired = [];
  const repair = db.transaction(() => {
    for (const table of tables) {
      try {
        const result = db.prepare(`UPDATE ${table} SET updated_at = COALESCE(updated_at, created_at, _local_updated_at, datetime('now')) WHERE updated_at IS NULL AND _sync_status IN ('pending','failed','conflict')`).run();
        if (result.changes) repaired.push({ table, count: result.changes });
      } catch (error) {
        if (!/no such column|no such table/i.test(error.message || '')) throw error;
      }
    }
  });
  repair();
  const remaining = db.prepare(`select count(*) count from sale_items where _sync_status in ('pending','failed','conflict') and updated_at is null`).get().count
    + db.prepare(`select count(*) count from inventory_movements where _sync_status in ('pending','failed','conflict') and updated_at is null`).get().count;
  fs.writeFileSync(path.join(__dirname, 'repair-local-sync-timestamps.result.json'), JSON.stringify({ backupPath, repaired, remainingNullTimestamps: remaining }, null, 2));
  db.close();
}).catch((error) => { try { db.close(); } catch {} throw error; });
