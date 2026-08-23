const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-offline-'));
const resultPath = path.join(__dirname, 'offline-core.result.txt');
process.on('uncaughtException', (err) => fs.writeFileSync(resultPath, `FAIL: ${err.stack || err}`));
process.on('unhandledRejection', (err) => fs.writeFileSync(resultPath, `FAIL: ${err.stack || err}`));
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return { app: { getPath: () => userData } };
  return originalLoad.call(this, request, parent, isMain);
};

const Database = require(path.join(root, 'node_modules/better-sqlite3'));
const { migrate } = require(path.join(root, 'electron/db/localSchema'));
const { QueryEngine } = require(path.join(root, 'electron/db/queryEngine'));
const localAuth = require(path.join(root, 'electron/auth/localAuth'));
const business = require(path.join(root, 'electron/businessOperations'));

const dbPath = path.join(userData, 'test.db');
let db = new Database(dbPath);
migrate(db);
const engine = new QueryEngine(db);

function exec(desc) {
  const result = engine.execute(desc);
  assert.strictEqual(result.error, null, result.error?.message);
  return result.data;
}

const adminId = '00000000-0000-0000-0000-000000000001';
exec({ table: 'profiles', action: 'insert', payload: {
  id: adminId, full_name: 'Admin', username: 'admin', role: 'admin', is_active: true
} });

const branchId = '00000000-0000-0000-0000-000000000010';
exec({ table: 'branches', action: 'insert', payload: { id: branchId, name: 'Main', code: 'MAIN' } });

const created = localAuth.createLocalUser(db, adminId, {
  fullName: 'Offline Cashier', username: 'cashier01', password: 'secret123', role: 'cashier', branchId
});
assert.ok(created.id);
assert.throws(() => localAuth.createLocalUser(db, adminId, {
  fullName: 'Unassigned Cashier', username: 'unassigned01', password: 'secret123', role: 'cashier'
}), /branch-required/);
assert.strictEqual(db.prepare('select count(*) c from _user_outbox').get().c, 1);
assert.strictEqual(localAuth.localLogin(db, { username: 'cashier01', password: 'secret123' }).username, 'cashier01');
assert.throws(() => localAuth.localLogin(db, { username: 'cashier01', password: 'wrong123' }), /invalid-credentials/);
assert.strictEqual(localAuth.getLocalProfile(db, created.id).branches.name, 'Main', 'offline active branch');

localAuth.updateLocalUser(db, adminId, created.id, { password: 'newsecret123', isActive: true });
assert.strictEqual(localAuth.localLogin(db, { username: 'cashier01', password: 'newsecret123' }).id, created.id);
assert.throws(() => localAuth.localLogin(db, { username: 'cashier01', password: 'secret123' }), /invalid-credentials/);
localAuth.updateLocalUser(db, adminId, created.id, { isActive: false });
assert.throws(() => localAuth.localLogin(db, { username: 'cashier01', password: 'newsecret123' }), /invalid-credentials/);
localAuth.updateLocalUser(db, adminId, created.id, { isActive: true });
assert.strictEqual(localAuth.localLogin(db, { username: 'cashier01', password: 'newsecret123' }).id, created.id);

const productId = '00000000-0000-0000-0000-000000000020';
const saleItemId = '00000000-0000-0000-0000-000000000021';
const otherBranchId = '00000000-0000-0000-0000-000000000011';
exec({ table: 'branches', action: 'insert', payload: { id: otherBranchId, name: 'Other', code: 'OTHER' } });
localAuth.updateLocalUser(db, adminId, created.id, { branchId: otherBranchId });
assert.strictEqual(localAuth.getLocalProfile(db, created.id).branches.name, 'Other', 'user branch can be reassigned');
localAuth.updateLocalUser(db, adminId, created.id, { branchId });
exec({ table: 'products', action: 'insert', payload: { id: productId, name: 'Wood', branch_id: branchId, stock_quantity: 10, price: 20 } });
exec({ table: 'products', action: 'insert', payload: { id: '00000000-0000-0000-0000-000000000022', name: 'Other Wood', branch_id: otherBranchId, stock_quantity: 3, price: 20 } });
engine.setContext({ role: 'cashier', branch_id: branchId });
assert.strictEqual(engine.execute({ table: 'products', action: 'select' }).data.length, 1, 'local branch scope');
assert.match(engine.execute({ table: 'products', action: 'insert', payload: { id: '00000000-0000-0000-0000-000000000023', name: 'Blocked', branch_id: otherBranchId } }).error.message, /branch-access-denied/);
engine.setContext(null);
exec({ table: 'sale_items', action: 'insert', payload: { id: saleItemId, product_id: productId, branch_id: branchId, product_name: 'Wood', quantity: 2, unit_price: 20, total: 40 } });
exec({ table: 'sale_items', action: 'insert', payload: { id: saleItemId, product_id: productId, branch_id: branchId, product_name: 'Wood', quantity: 2, unit_price: 20, total: 40 } });
assert.strictEqual(db.prepare('select stock_quantity from products where id=?').get(productId).stock_quantity, 8);

exec({ table: 'customers', action: 'insert', payload: { id: '00000000-0000-0000-0000-000000000030', name: 'Reset Customer', branch_id: branchId } });
exec({ table: 'suppliers', action: 'insert', payload: { id: '00000000-0000-0000-0000-000000000031', name: 'Reset Supplier', branch_id: branchId } });
business.resetAllAccounts(db, { id: adminId, role: 'admin' });
assert.strictEqual(db.prepare('select stock_quantity from products where id=?').get(productId).stock_quantity, 0, 'reset zeros stock');
assert.strictEqual(db.prepare('select _deleted from products where id=?').get(productId)._deleted, 0, 'reset keeps products');
assert.strictEqual(db.prepare("select _deleted from customers where name='Reset Customer'").get()._deleted, 1, 'reset removes customer accounts');
assert.strictEqual(db.prepare("select _deleted from suppliers where name='Reset Supplier'").get()._deleted, 1, 'reset removes supplier accounts');

exec({ table: 'products', action: 'delete', filters: [{ col: 'id', op: 'eq', val: productId }] });
assert.strictEqual(engine.execute({ table: 'products', action: 'select', filters: [{ col: 'id', op: 'eq', val: productId }] }).data.length, 0);
assert.ok(db.prepare('select deleted_at from products where id=?').get(productId).deleted_at);

localAuth.deleteLocalUser(db, adminId, created.id);
assert.strictEqual(db.prepare('select _deleted from profiles where id=?').get(created.id)._deleted, 1);
assert.strictEqual(db.prepare('select operation from _user_outbox where user_id=?').get(created.id).operation, 'delete');

db.close();
db = new Database(dbPath);
migrate(db);
assert.strictEqual(db.prepare('select count(*) c from _user_outbox').get().c, 1, 'outbox survives restart');
db.close();
fs.rmSync(userData, { recursive: true, force: true });
fs.writeFileSync(resultPath, 'offline-core: PASS');
console.log('offline-core: PASS');
