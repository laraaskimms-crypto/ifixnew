const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { migrate } = require('../electron/db/localSchema');
const business = require('../electron/businessOperations');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pes-fresh-fractional-e2e-'));
const dbPath = path.join(dir, 'pos-local.db');
const resultPath = path.join(__dirname, 'fractional-inventory-returns-e2e.result.json');
const ids = {
  branch: 'e2e-v21-branch-000000000001',
  admin: 'e2e-v21-admin-000000000001',
  product: 'e2e-v21-product-000000000001',
  negativeProduct: 'e2e-v21-product-000000000002',
  customer: 'e2e-v21-customer-000000000001',
  cancellationCustomer: 'e2e-v21-customer-000000000002',
  supplier: 'e2e-v21-supplier-000000000001'
};
const ctx = { id: ids.admin, role: 'admin', branch_id: ids.branch };

function seed(db) {
  migrate(db);
  const ts = new Date().toISOString();
  db.prepare('insert or ignore into profiles (id,full_name,username,role,is_active,is_owner_admin,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?)').run(ids.admin, 'V21 Admin', 'v21admin', 'admin', 1, 1, ts, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into branches (id,name,code,is_active,created_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?)').run(ids.branch, 'V21 Branch', 'V21', 1, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into products (id,name,branch_id,price,cost,stock_quantity,low_stock_threshold,unit,is_active,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(ids.product, 'V21 Fractional Wood', ids.branch, 100, 70, 10.5, 1, 'piece', 1, ts, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into products (id,name,branch_id,price,cost,stock_quantity,low_stock_threshold,unit,is_active,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(ids.negativeProduct, 'V21 Negative Guard', ids.branch, 100, 70, 1.2, 1, 'piece', 1, ts, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into customers (id,name,branch_id,total_purchases,balance,visits_count,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?)').run(ids.customer, 'V21 Customer', ids.branch, 0, 0, 0, ts, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into customers (id,name,branch_id,total_purchases,balance,visits_count,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?)').run(ids.cancellationCustomer, 'Cancellation Customer', ids.branch, 0, 0, 0, ts, ts, 'synced', 0, 0);
  db.prepare('insert or ignore into suppliers (id,name,branch_id,balance,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?)').run(ids.supplier, 'V21 Supplier', ids.branch, 2000, ts, ts, 'synced', 0, 0);
}

function salePayload(saleId, itemId, productId, quantity, price = 100, customerId = ids.customer, paidAmount = 0) {
  return { saleId, branchId: ids.branch, cashierId: ids.admin, customerId, paidAmount, paymentMethod: 'cash', cart: [{ id: productId, itemId, name: 'V21 Fractional Wood', qty: quantity, price, defaultPrice: price, cost: 70 }] };
}

let db = new Database(dbPath);
seed(db);
business.createSale(db, ctx, salePayload('e2e-v21-sale-000000000001', 'e2e-v21-item-000000000001', ids.product, 1.15));
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 9.35);
business.createSale(db, ctx, salePayload('e2e-v21-sale-000000000002', 'e2e-v21-item-000000000002', ids.product, 1.20));
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 8.15);

db.close();
db = new Database(dbPath);
migrate(db);
business.createSale(db, ctx, salePayload('e2e-v21-sale-000000000002', 'e2e-v21-item-000000000002', ids.product, 1.20));
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 8.15);
assert.strictEqual(db.prepare('select count(*) c from sales where id=?').get('e2e-v21-sale-000000000002').c, 1);
assert.strictEqual(db.prepare('select count(*) c from inventory_movements where id=?').get('e2e-v21-item-000000000002').c, 1);

assert.throws(() => business.createSale(db, ctx, salePayload('e2e-v21-negative-sale', 'e2e-v21-negative-item', ids.negativeProduct, 1.21, 100, null, 121)), /INSUFFICIENT_STOCK/);
assert.strictEqual(db.prepare('select count(*) c from sales where id=?').get('e2e-v21-negative-sale').c, 0);
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.negativeProduct).stock_quantity.toFixed(3)), 1.2);

business.createSale(db, ctx, salePayload('e2e-v21-sale-000000000003', 'e2e-v21-item-000000000003', ids.product, 2.50));
const returned = business.createReturn(db, ctx, {
  returnId: 'e2e-v21-return-000000000001',
  saleId: 'e2e-v21-sale-000000000003',
  branchId: ids.branch,
  createdBy: ids.admin,
  items: [{ saleItemId: 'e2e-v21-item-000000000003', returnItemId: 'e2e-v21-return-item-000000000001', quantity: 1.15 }]
});
assert.strictEqual(Number(returned.total), 115);
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 6.8);
assert.throws(() => business.createReturn(db, ctx, { returnId: 'e2e-v21-return-000000000002', saleId: 'e2e-v21-sale-000000000003', branchId: ids.branch, items: [{ saleItemId: 'e2e-v21-item-000000000003', quantity: 1.36 }] }), /RETURN_QUANTITY_EXCEEDS_SOLD/);

// A full cancellation reverses the invoice itself, its invoice-time payment,
// and the customer aggregates; the product row remains active and stock is restored.
business.createSale(db, ctx, salePayload('e2e-v21-sale-000000000004', 'e2e-v21-item-000000000004', ids.product, 0.5, 100, ids.customer, 50));
business.createReturn(db, ctx, {
  returnId: 'e2e-v21-return-000000000003', saleId: 'e2e-v21-sale-000000000004', branchId: ids.branch,
  createdBy: ids.admin, items: [{ saleItemId: 'e2e-v21-item-000000000004', quantity: 0.5 }]
});
assert.strictEqual(db.prepare('select status from sales where id=?').get('e2e-v21-sale-000000000004').status, 'refunded');
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 6.8);
assert.strictEqual(db.prepare("select count(*) c from customer_payments where notes='دفعة عند البيع' and _deleted=0").get().c, 0);
assert.strictEqual(Number(db.prepare('select balance from customers where id=?').get(ids.customer).balance.toFixed(3)), 320);

const payment = business.addCustomerPayment(db, ctx, { paymentId: 'e2e-v21-customer-payment-000000000001', customerId: ids.customer, branchId: ids.branch, amount: 100, paymentMethod: 'cash', receivedBy: ids.admin });
business.addCustomerPayment(db, ctx, { paymentId: payment.id, customerId: ids.customer, branchId: ids.branch, amount: 100, paymentMethod: 'cash', receivedBy: ids.admin });
assert.strictEqual(db.prepare('select count(*) c from customer_payments where id=?').get(payment.id).c, 1);
assert.strictEqual(Number(db.prepare('select balance from customers where id=?').get(ids.customer).balance.toFixed(3)), 220);

const supplierPayment = business.addSupplierPayment(db, ctx, { paymentId: 'e2e-v21-supplier-payment-000000000001', supplierId: ids.supplier, branchId: ids.branch, amount: 500, paymentMethod: 'cash', createdBy: ids.admin });
business.addSupplierPayment(db, ctx, { paymentId: supplierPayment.id, supplierId: ids.supplier, branchId: ids.branch, amount: 500, paymentMethod: 'cash', createdBy: ids.admin });
assert.strictEqual(db.prepare('select count(*) c from supplier_payments where id=?').get(supplierPayment.id).c, 1);
assert.strictEqual(Number(db.prepare('select balance from suppliers where id=?').get(ids.supplier).balance.toFixed(3)), 1500);

const ts = new Date().toISOString();
db.prepare("update products set stock_quantity=stock_quantity+1 where id=?").run(ids.product);
db.prepare("update suppliers set balance=balance+75 where id=?").run(ids.supplier);
db.prepare("insert into purchases (id,invoice_number,supplier_id,branch_id,subtotal,total,paid_amount,status,created_by,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run('e2e-v21-purchase-cancel', 'PUR-CANCEL', ids.supplier, ids.branch, 100, 100, 25, 'completed', ids.admin, ts, ts, 'synced', 0, 0);
db.prepare("insert into purchase_items (id,purchase_id,branch_id,product_id,product_name,quantity,unit_cost,total,created_at,updated_at,_sync_status,_dirty,_deleted) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run('e2e-v21-purchase-cancel-item', 'e2e-v21-purchase-cancel', ids.branch, ids.product, 'V21 Fractional Wood', 1, 100, 100, ts, ts, 'synced', 0, 0);
business.cancelPurchase(db, ctx, { purchaseId: 'e2e-v21-purchase-cancel' });
assert.strictEqual(db.prepare('select status from purchases where id=?').get('e2e-v21-purchase-cancel').status, 'cancelled');
assert.strictEqual(Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)), 6.8);
assert.strictEqual(Number(db.prepare('select balance from suppliers where id=?').get(ids.supplier).balance.toFixed(3)), 1475);
assert.strictEqual(Number(db.prepare("select amount from supplier_payments where note like 'رصيد متاح للمورد%' and _deleted=0 order by created_at desc limit 1").get().amount), 25);

const ledger = business.stockLedger(db, ctx, { productId: ids.product, branchId: ids.branch });
assert.strictEqual(Number(ledger.at(-1).balance_after.toFixed(3)), Number(db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity.toFixed(3)));

// Payment 500 is spread across two 900 invoices. Cancelling the first must
// retain only the 100 still assigned to the second invoice, not the original
// payment amount (which used to produce a false -100 customer balance).
business.createSale(db, ctx, salePayload('e2e-v21-sale-cancel-a', 'e2e-v21-item-cancel-a', ids.product, 1, 900, ids.cancellationCustomer, 500));
business.createSale(db, ctx, salePayload('e2e-v21-sale-cancel-b', 'e2e-v21-item-cancel-b', ids.product, 1, 900, ids.cancellationCustomer, 500));
business.addCustomerPayment(db, ctx, { paymentId: 'e2e-v21-cancel-payment', customerId: ids.cancellationCustomer, branchId: ids.branch, amount: 500, paymentMethod: 'cash', receivedBy: ids.admin });
assert.strictEqual(Number(db.prepare('select balance from customers where id=?').get(ids.cancellationCustomer).balance), 300);
business.createReturn(db, ctx, { returnId: 'e2e-v21-return-cancel-a', saleId: 'e2e-v21-sale-cancel-a', branchId: ids.branch, createdBy: ids.admin, items: [{ saleItemId: 'e2e-v21-item-cancel-a', quantity: 1 }] });
assert.strictEqual(Number(db.prepare('select balance from customers where id=?').get(ids.cancellationCustomer).balance), -600);
assert.strictEqual(Number(db.prepare('select COALESCE(sum(amount),0) total from customer_payments where customer_id=? and _deleted=0').get(ids.cancellationCustomer).total), 1500);
assert.strictEqual(Number(db.prepare("select COALESCE(sum(amount),0) total from customer_payment_allocations where sale_id='e2e-v21-sale-cancel-b' and _deleted=0").get().total), 900);
assert.match(db.prepare("select notes from customer_payments where customer_id=? and _deleted=0 and notes like 'رصيد متاح%' limit 1").get(ids.cancellationCustomer).notes, /رصيد متاح/);
business.createSale(db, ctx, salePayload('e2e-v21-sale-credit-use', 'e2e-v21-item-credit-use', ids.product, 0.5, 1000, ids.cancellationCustomer, 0));
assert.strictEqual(Number(db.prepare('select paid_amount from sales where id=?').get('e2e-v21-sale-credit-use').paid_amount), 500);
assert.strictEqual(Number(db.prepare('select balance from customers where id=?').get(ids.cancellationCustomer).balance), -100);
const result = {
  fractional: { afterFirst: 9.35, afterSecond: 8.15 },
  negativeRollback: true,
  partialReturn: { returned: 1.15, remainingSold: 1.35, stock: 6.8 },
  customerPaymentCount: db.prepare('select count(*) c from customer_payments where _deleted=0').get().c,
  customerBalance: db.prepare('select balance from customers where id=?').get(ids.customer).balance,
  supplierPaymentCount: db.prepare('select count(*) c from supplier_payments where _deleted=0').get().c,
  supplierBalance: db.prepare('select balance from suppliers where id=?').get(ids.supplier).balance,
  stockLedgerLast: ledger.at(-1).balance_after,
  stock: db.prepare('select stock_quantity from products where id=?').get(ids.product).stock_quantity,
  counts: {
    sales: db.prepare('select count(*) c from sales where _deleted=0').get().c,
    saleItems: db.prepare('select count(*) c from sale_items where _deleted=0').get().c,
    movements: db.prepare('select count(*) c from inventory_movements where _deleted=0').get().c,
    returns: db.prepare('select count(*) c from sale_returns where _deleted=0').get().c
  }
};
fs.writeFileSync(resultPath, JSON.stringify({ pass: true, result }, null, 2));
console.log('fractional-inventory-returns-e2e: PASS', JSON.stringify(result));
db.close();
