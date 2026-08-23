const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { migrate } = require('../electron/db/localSchema');
const business = require('../electron/businessOperations');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-ledger-e2e-'));
const db = new Database(path.join(dir, 'pos-local.db'));
migrate(db);
const branch = 'ledger-e2e-branch';
const admin = 'ledger-e2e-admin';
const product = 'ledger-e2e-product';
const supplier = 'ledger-e2e-supplier';
const now = new Date().toISOString();
const sync = ['synced', 0, 0];
db.prepare('insert into profiles (id,full_name,username,role,is_active,is_owner_admin,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?)').run(admin, 'Ledger Admin', 'ledger-admin', 'admin', 1, 1, now, now, ...sync);
db.prepare('insert into branches (id,name,code,is_active,created_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?)').run(branch, 'Ledger Branch', 'LE', 1, now, ...sync);
db.prepare('insert into products (id,name,branch_id,price,cost,stock_quantity,low_stock_threshold,unit,is_active,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(product, 'Ledger Product', branch, 100, 70, 5, 1, 'piece', 1, now, now, ...sync);
db.prepare('insert into suppliers (id,name,branch_id,balance,opening_balance,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?)').run(supplier, 'Ledger Supplier', branch, 1000, 0, now, now, ...sync);
db.prepare('insert into purchases (id,invoice_number,supplier_id,branch_id,subtotal,total,paid_amount,status,created_by,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('ledger-purchase', 'PUR-LEDGER', supplier, branch, 140, 140, 0, 'completed', admin, now, now, ...sync);
db.prepare('insert into purchase_items (id,purchase_id,branch_id,product_id,product_name,quantity,unit_cost,total,created_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?)').run('ledger-purchase-item', 'ledger-purchase', branch, product, 'Ledger Product', 2, 70, 140, now, ...sync);
db.prepare('update suppliers set balance = balance + 140 where id = ?').run(supplier);

assert.throws(() => business.adjustStock(db, { id: admin, role: 'admin', branch_id: branch }, { productId: product, branchId: branch, type: 'out', quantity: 6, userId: admin }), /INSUFFICIENT_STOCK/);
assert.strictEqual(db.prepare('select stock_quantity from products where id=?').get(product).stock_quantity, 5);
business.adjustStock(db, { id: admin, role: 'admin', branch_id: branch }, { productId: product, branchId: branch, type: 'in', quantity: 0.25, userId: admin, reason: 'fractional adjustment' });
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(product).stock_quantity.toFixed(3)), 5.25);

const returned = business.createPurchaseReturn(db, { id: admin, role: 'admin', branch_id: branch }, {
  returnId: 'ledger-return', purchaseId: 'ledger-purchase', branchId: branch, createdBy: admin,
  items: [{ purchaseItemId: 'ledger-purchase-item', returnItemId: 'ledger-return-item', quantity: 0.5 }]
});
assert.strictEqual(Number(returned.total), 35);
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(product).stock_quantity.toFixed(3)), 4.75);
assert.strictEqual(Number(db.prepare('select balance from suppliers where id=?').get(supplier).balance.toFixed(3)), 1105);
business.createPurchaseReturn(db, { id: admin, role: 'admin', branch_id: branch }, { returnId: 'ledger-return', purchaseId: 'ledger-purchase', branchId: branch, items: [{ purchaseItemId: 'ledger-purchase-item', quantity: 0.5 }] });
assert.strictEqual(db.prepare('select count(*) c from purchase_returns where id=? and _deleted=0').get('ledger-return').c, 1);
assert.strictEqual(db.prepare('select count(*) c from inventory_movements where type=? and _deleted=0').get('purchase_return').c, 1);
fs.writeFileSync(path.join(__dirname, 'supplier-stock-atomic-e2e.result.json'), JSON.stringify({ pass: true, result: { negativeStockRejected: true, fractionalAdjustment: 0.25, purchaseReturn: 0.5, stock: 4.75, supplierBalance: 1105, purchaseReturnRows: 1, purchaseReturnMovements: 1 } }, null, 2));
db.close();
