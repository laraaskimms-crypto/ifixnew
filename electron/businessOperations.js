const crypto = require('crypto');
const { toScaled, fromScaled, multiply, money } = require('./lib/decimal');

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const err = (message) => { throw new Error(message); };

function roleInvoiceLetter(role) {
  return ({ admin: 'A', manager: 'M', cashier: 'C', technician: 'F' })[role] || 'C';
}

function generateUserInvoiceNumber(db, userId, role) {
  const profile = userId ? db.prepare('SELECT invoice_prefix FROM profiles WHERE id=? AND _deleted=0').get(userId) : null;
  const prefix = profile?.invoice_prefix || `${roleInvoiceLetter(role)}00`;
  const rows = db.prepare(`
    SELECT invoice_number number FROM sales WHERE invoice_number LIKE ? AND _deleted=0
    UNION ALL
    SELECT repair_number number FROM repair_orders WHERE repair_number LIKE ? AND _deleted=0
  `).all(`${prefix}-%`, `${prefix}-%`);
  let max = 0;
  const safePrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${safePrefix}-(\\d+)$`);
  for (const row of rows) {
    const match = re.exec(String(row.number || ''));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(6, '0')}`;
}

function insertRow(db, table, row) {
  const timestamp = now();
  const internal = { updated_at: row.updated_at || timestamp, _sync_status: 'pending', _dirty: 1, _deleted: 0, _local_updated_at: timestamp };
  const full = { ...row, ...internal };
  const columns = Object.keys(full);
  db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...columns.map((c) => full[c]));
  return row;
}

function assertContext(context, branchId) {
  if (!context) err('not-authenticated');
  if (context.role !== 'admin' && context.branch_id !== branchId) err('branch-access-denied');
}

function applyAvailableCreditToSales(db, { customerId, branchId, saleId = null, createdAt = now() }) {
  const sales = db.prepare(`SELECT id, total FROM sales WHERE customer_id=? AND branch_id=? AND status='completed' AND _deleted=0
    ${saleId ? 'AND id=?' : ''} ORDER BY created_at ASC, id ASC`).all(...(saleId ? [customerId, branchId, saleId] : [customerId, branchId]));
  const credits = db.prepare(`SELECT p.id, p.amount - COALESCE(SUM(a.amount), 0) available
    FROM customer_payments p LEFT JOIN customer_payment_allocations a ON a.payment_id=p.id AND a._deleted=0
    WHERE p.customer_id=? AND p.branch_id=? AND p._deleted=0
    GROUP BY p.id, p.amount HAVING p.amount - COALESCE(SUM(a.amount), 0) > 0
    ORDER BY p.paid_at ASC, p.created_at ASC, p.id ASC`).all(customerId, branchId);
  let applied = 0;
  const affectedSales = new Set();
  for (const credit of credits) {
    let available = Number(credit.available || 0);
    for (const sale of sales) {
      if (available <= 0) break;
      const allocated = Number(db.prepare('SELECT COALESCE(SUM(amount),0) total FROM customer_payment_allocations WHERE sale_id=? AND _deleted=0').get(sale.id).total || 0);
      const due = Math.max(Number(sale.total || 0) - allocated, 0);
      const amount = Math.min(available, due);
      if (amount <= 0) continue;
      insertRow(db, 'customer_payment_allocations', { id: id(), payment_id: credit.id, sale_id: sale.id, amount, created_at: createdAt });
      available -= amount;
      applied += amount;
      affectedSales.add(sale.id);
    }
  }
  for (const targetId of affectedSales) {
    const paid = Number(db.prepare('SELECT COALESCE(SUM(amount),0) total FROM customer_payment_allocations WHERE sale_id=? AND _deleted=0').get(targetId).total || 0);
    const sale = db.prepare('SELECT total FROM sales WHERE id=?').get(targetId);
    db.prepare(`UPDATE sales SET paid_amount=?, payment_status=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(paid, paid <= 0 ? 'unpaid' : paid < Number(sale.total) ? 'partial' : 'paid', createdAt, createdAt, targetId);
  }
  for (const credit of credits) {
    const remaining = Number(db.prepare('SELECT p.amount - COALESCE(SUM(a.amount),0) total FROM customer_payments p LEFT JOIN customer_payment_allocations a ON a.payment_id=p.id AND a._deleted=0 WHERE p.id=? GROUP BY p.id, p.amount').get(credit.id)?.total || 0);
    if (remaining <= 0) {
      db.prepare(`UPDATE customer_payments SET notes=CASE WHEN notes LIKE 'رصيد متاح للعميل بعد إلغاء فاتورة%' THEN NULL ELSE notes END,
        updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(createdAt, createdAt, credit.id);
    }
  }
  const availableCredit = Number(db.prepare(`SELECT COALESCE(SUM(p.amount - COALESCE(a.total, 0)), 0) total FROM customer_payments p
    LEFT JOIN (SELECT payment_id, SUM(amount) total FROM customer_payment_allocations WHERE _deleted=0 GROUP BY payment_id) a ON a.payment_id=p.id
    WHERE p.customer_id=? AND p.branch_id=? AND p._deleted=0`).get(customerId, branchId).total || 0);
  return { applied, availableCredit, settledInvoices: affectedSales.size };
}

function applyCustomerAvailableCredit(db, context, payload) {
  assertContext(context, payload.branchId);
  return db.transaction(() => applyAvailableCreditToSales(db, {
    customerId: payload.customerId, branchId: payload.branchId, createdAt: now()
  }))();
}

// A system-wide accounting reset is deliberately separate from normal CRUD.
// It leaves the product catalogue and all branch settings intact, while
// tombstoning the account/ledger rows so the sync engine propagates the
// reset to Supabase instead of resurrecting data on the next pull.
function hardDeleteAllBusinessData(db, context) {
  if (!context || context.role !== 'admin') err('permission-denied');
  const tables = [
    'repair_notifications','repair_photos','repair_status_history','repair_payments','repair_parts_used','repair_orders',
    'customer_payment_allocations','customer_payments','cash_movements','cash_shifts',
    'employee_transactions','employee_branch_rates','employees',
    'supplier_payments','purchase_return_items','purchase_returns','purchase_items','purchases','suppliers',
    'sale_return_items','sale_returns','sale_items','invoices','sales','inventory_movements','stock_transfers',
    'transactions','customers','technicians','products','categories'
  ];
  return db.transaction(() => {
    const deleted = {};
    for (const table of tables) {
      try { deleted[table] = db.prepare(`DELETE FROM ${table}`).run().changes; } catch { deleted[table] = 0; }
    }
    try { db.prepare('DELETE FROM _user_outbox').run(); } catch {}
    try { db.prepare('DELETE FROM _sync_log').run(); } catch {}
    try { db.prepare('DELETE FROM _sync_conflicts').run(); } catch {}
    // _sync_meta only contains per-table pull cursors; identity/device
    // settings live elsewhere. Keeping old cursors after a hard reset would
    // cause the next sync to skip remote rows because their watermarks are
    // still ahead of the freshly emptied local database.
    try { db.prepare('DELETE FROM _sync_meta').run(); } catch {}
    return { deleted, success: true };
  })();
}

function createSale(db, context, payload) {
  const branchId = payload.branchId;
  assertContext(context, branchId);
  const cart = payload.cart || [];
  if (!cart.length) err('EMPTY_CART');
  const saleId = payload.saleId || id();
  const createdAt = now();
  const items = cart.map((item) => {
    const qty = toScaled(item.qty, 'quantity');
    if (qty <= 0) err('INVALID_QUANTITY');
    const price = toScaled(item.price, 'price');
    const cost = toScaled(item.cost || 0, 'cost');
    const discount = toScaled(item.discount || 0, 'discount');
    return { ...item, productId: item.id, id: item.itemId || id(), qty, price, cost, discount, total: money(fromScaled(multiply(fromScaled(price), fromScaled(qty))) - fromScaled(discount)) };
  });
  const subtotalScaled = items.reduce((s, item) => s + multiply(fromScaled(item.price), fromScaled(item.qty)), 0);
  const discountScaled = toScaled(payload.discount || 0, 'discount');
  const taxScaled = toScaled(payload.tax || 0, 'tax');
  const totalScaled = Math.max(subtotalScaled - discountScaled + taxScaled, 0);
  const paidScaled = Math.min(Math.max(toScaled(payload.paidAmount ?? fromScaled(totalScaled), 'paid_amount'), 0), totalScaled);
  const customerId = payload.customerId || null;
  return db.transaction(() => {
    if (db.prepare('SELECT id FROM sales WHERE id = ? AND _deleted = 0').get(saleId)) return db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    const invoiceNumber = payload.invoiceNumber || generateUserInvoiceNumber(db, payload.cashierId || context.id, context.role);
    for (const item of items) {
      const product = db.prepare('SELECT id, stock_quantity, branch_id FROM products WHERE id = ? AND _deleted = 0').get(item.productId);
      if (!product) err('PRODUCT_NOT_FOUND');
      if (context.role !== 'admin' && product.branch_id !== branchId) err('branch-access-denied');
      const result = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity >= ? AND _deleted = 0').run(fromScaled(item.qty), product.id, fromScaled(item.qty));
      if (result.changes !== 1) err('INSUFFICIENT_STOCK');
    }
    const sale = insertRow(db, 'sales', {
      id: saleId, invoice_number: invoiceNumber, branch_id: branchId, cashier_id: payload.cashierId || context.id,
      customer_id: customerId, employee_id: payload.employeeId || null, subtotal: fromScaled(subtotalScaled), discount: fromScaled(discountScaled),
      tax: fromScaled(taxScaled), total: fromScaled(totalScaled), paid_amount: fromScaled(paidScaled), change_amount: Math.max(0, Number(payload.paidAmount ?? fromScaled(totalScaled)) - fromScaled(totalScaled)),
      payment_method: payload.paymentMethod || 'cash', payment_status: paidScaled <= 0 ? 'unpaid' : paidScaled < totalScaled ? 'partial' : 'paid',
      status: 'completed', customer_name: payload.customerName || null, notes: payload.notes || null, created_at: createdAt, updated_at: createdAt
    });
    for (const item of items) {
      const productId = item.productId;
      insertRow(db, 'sale_items', {
        id: item.id, sale_id: saleId, branch_id: branchId, product_id: productId, product_name: item.name,
        quantity: fromScaled(item.qty), unit_price: fromScaled(item.price), original_unit_price: fromScaled(toScaled(item.defaultPrice ?? item.price)),
        unit_cost: fromScaled(item.cost), discount: fromScaled(item.discount), total: item.total, created_at: createdAt
      });
      // Stable movement id = sale item id makes retries and cloud trigger
      // replay idempotent. Quantity is signed by movement type.
      insertRow(db, 'inventory_movements', { id: item.id, product_id: productId, branch_id: branchId, type: 'sale', quantity: -fromScaled(item.qty), reason: 'بيع - فاتورة', created_by: payload.cashierId || context.id, created_at: createdAt });
    }
    insertRow(db, 'invoices', { id: id(), sale_id: saleId, invoice_number: invoiceNumber, printed_count: 0, created_at: createdAt });
    if (customerId) {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ? AND _deleted = 0').get(customerId);
      if (customer) {
        db.prepare('UPDATE customers SET total_purchases = total_purchases + ?, balance = balance + ?, visits_count = visits_count + 1, last_visit_at = ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?')
          .run(fromScaled(totalScaled), fromScaled(totalScaled - paidScaled), createdAt, createdAt, 'pending', createdAt, customerId);
        if (paidScaled > 0) {
          const paymentId = id();
          insertRow(db, 'customer_payments', { id: paymentId, customer_id: customerId, branch_id: branchId, amount: fromScaled(paidScaled), payment_method: payload.paymentMethod || 'cash', paid_at: createdAt, received_by: payload.cashierId || context.id, notes: 'دفعة عند البيع', created_at: createdAt });
          insertRow(db, 'customer_payment_allocations', { id: id(), payment_id: paymentId, sale_id: saleId, amount: fromScaled(paidScaled), created_at: createdAt });
        }
        // Available credit left from a cancelled invoice is applied before
        // asking the customer for new money. This changes the invoice's paid
        // state only; the customer's net balance is already correct because
        // no new payment was created for this credit.
        applyAvailableCreditToSales(db, { customerId, branchId, saleId, createdAt });
      }
    }
    return { ...(db.prepare('SELECT * FROM sales WHERE id=?').get(saleId) || sale), customer_phone: payload.customerPhone || '' };
  })();
}

function createReturn(db, context, payload) {
  assertContext(context, payload.branchId);
  const returnId = payload.returnId || id();
  const createdAt = now();
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM sale_returns WHERE id = ? AND _deleted = 0').get(returnId);
    if (existing) return existing;
    const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND _deleted = 0').get(payload.saleId);
    if (!sale || sale.status !== 'completed') err('SALE_NOT_ACTIVE');
    const sourceItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ? AND _deleted = 0').all(sale.id);
    const prior = db.prepare('SELECT original_sale_item_id, SUM(quantity) qty FROM sale_return_items WHERE _deleted = 0 GROUP BY original_sale_item_id').all();
    const returnedByItem = new Map(prior.map((r) => [r.original_sale_item_id, Number(r.qty)]));
    const requested = payload.items || [];
    if (!requested.length) err('EMPTY_RETURN');
    let total = 0;
    const lines = [];
    const requestedByItem = new Map();
    for (const request of requested) {
      const original = sourceItems.find((item) => item.id === request.saleItemId);
      if (!original) err('RETURN_ITEM_NOT_FOUND');
      const qty = toScaled(request.quantity, 'return_quantity');
      const available = toScaled(original.quantity) - toScaled(returnedByItem.get(original.id) || 0);
      if (qty <= 0 || qty > available) err('RETURN_QUANTITY_EXCEEDS_SOLD');
      const lineTotal = money(fromScaled(multiply(fromScaled(qty), fromScaled(toScaled(original.unit_price)))) - Number(original.discount || 0));
      total += lineTotal;
      lines.push({ id: request.returnItemId || id(), original, qty, lineTotal });
      requestedByItem.set(original.id, qty);
    }
    const isFullCancellation = sourceItems.length > 0 && sourceItems.every((item) =>
      toScaled(returnedByItem.get(item.id) || 0) + (requestedByItem.get(item.id) || 0) === toScaled(item.quantity)
    );
    insertRow(db, 'sale_returns', { id: returnId, original_sale_id: sale.id, branch_id: payload.branchId, customer_id: sale.customer_id || null, total: money(total), refund_method: payload.refundMethod || sale.payment_method || 'cash', status: 'completed', created_by: payload.createdBy || context.id, notes: payload.notes || null, created_at: createdAt, updated_at: createdAt });
    for (const line of lines) {
      const productId = line.original.product_id;
      insertRow(db, 'sale_return_items', { id: line.id, return_id: returnId, original_sale_id: sale.id, original_sale_item_id: line.original.id, branch_id: payload.branchId, product_id: productId, quantity: fromScaled(line.qty), unit_price: line.original.unit_price, unit_cost: line.original.unit_cost, total: line.lineTotal, created_at: createdAt });
      if (productId) {
        db.prepare('UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ?').run(fromScaled(line.qty), productId);
        insertRow(db, 'inventory_movements', { id: line.id, product_id: productId, branch_id: payload.branchId, type: 'refund', quantity: fromScaled(line.qty), reason: `مرتجع الفاتورة ${sale.invoice_number}`, created_by: payload.createdBy || context.id, created_at: createdAt });
      }
    }
    if ((payload.refundMethod || sale.payment_method || 'cash') === 'cash' && total > 0) {
      const openShift = db.prepare(`SELECT id FROM cash_shifts WHERE branch_id=? AND status='open' AND _deleted=0 LIMIT 1`).get(payload.branchId);
      if (!openShift) err('CASH_DRAWER_CLOSED');
      insertRow(db, 'cash_movements', {
        id: id(), shift_id: openShift.id, branch_id: payload.branchId, type: 'cash_out',
        amount: money(total), reason: `مرتجع فاتورة ${sale.invoice_number}`,
        created_by: payload.createdBy || context.id, created_at: createdAt
      });
    }
    if (sale.customer_id) {
      if (isFullCancellation) {
        const paymentRows = db.prepare(`SELECT payment_id, COALESCE(SUM(amount), 0) amount
          FROM customer_payment_allocations WHERE sale_id = ? AND _deleted = 0 GROUP BY payment_id`).all(sale.id);
        db.prepare(`UPDATE customer_payment_allocations
          SET _deleted=1, _dirty=1, _sync_status='pending', deleted_at=?, updated_at=?, _local_updated_at=?
          WHERE sale_id=? AND _deleted=0`).run(createdAt, createdAt, createdAt, sale.id);

        // Money already received is never discarded when an invoice is
        // cancelled. Re-apply it to the customer's other open invoices in
        // chronological order; any remainder stays on the payment as an
        // explicitly labelled available credit.
        const openSales = db.prepare(`SELECT id, total FROM sales
          WHERE customer_id=? AND branch_id=? AND id<>? AND status='completed' AND _deleted=0
          ORDER BY created_at ASC, id ASC`).all(sale.customer_id, sale.branch_id, sale.id);
        const affectedSales = new Set();
        for (const payment of paymentRows) {
          let available = Number(payment.amount || 0);
          for (const target of openSales) {
            if (available <= 0) break;
            const allocated = Number(db.prepare('SELECT COALESCE(SUM(amount), 0) total FROM customer_payment_allocations WHERE sale_id=? AND _deleted=0').get(target.id).total || 0);
            const due = Math.max(Number(target.total || 0) - allocated, 0);
            const applied = Math.min(available, due);
            if (applied <= 0) continue;
            insertRow(db, 'customer_payment_allocations', { id: id(), payment_id: payment.payment_id, sale_id: target.id, amount: applied, created_at: createdAt });
            available -= applied;
            affectedSales.add(target.id);
          }
          const note = available > 0 ? `رصيد متاح للعميل بعد إلغاء فاتورة ${sale.invoice_number}` : null;
          db.prepare(`UPDATE customer_payments SET notes=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=?
            WHERE id=? AND _deleted=0`).run(note, createdAt, createdAt, payment.payment_id);
        }
        for (const targetId of affectedSales) {
          const paid = Number(db.prepare('SELECT COALESCE(SUM(amount), 0) total FROM customer_payment_allocations WHERE sale_id=? AND _deleted=0').get(targetId).total || 0);
          const target = db.prepare('SELECT total FROM sales WHERE id=?').get(targetId);
          db.prepare(`UPDATE sales SET paid_amount=?, payment_status=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
            .run(paid, paid <= 0 ? 'unpaid' : paid < Number(target.total) ? 'partial' : 'paid', createdAt, createdAt, targetId);
        }
        const activeSalesTotal = Number(db.prepare(`SELECT COALESCE(SUM(total), 0) total FROM sales
          WHERE customer_id=? AND branch_id=? AND status='completed' AND _deleted=0`).get(sale.customer_id, sale.branch_id).total || 0);
        const activeReturnsTotal = Number(db.prepare(`SELECT COALESCE(SUM(r.total), 0) total FROM sale_returns r
          JOIN sales s ON s.id=r.original_sale_id WHERE r.customer_id=? AND r.branch_id=?
          AND r.status='completed' AND r._deleted=0 AND s.status='completed' AND s._deleted=0`).get(sale.customer_id, sale.branch_id).total || 0);
        const paymentsTotal = Number(db.prepare('SELECT COALESCE(SUM(amount), 0) total FROM customer_payments WHERE customer_id=? AND branch_id=? AND _deleted=0').get(sale.customer_id, sale.branch_id).total || 0);
        db.prepare(`UPDATE customers SET balance=?,
          total_purchases=MAX(total_purchases - ?, 0), visits_count=MAX(visits_count - 1, 0),
          updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
          .run(activeSalesTotal - activeReturnsTotal - paymentsTotal, Number(sale.total || 0), createdAt, createdAt, sale.customer_id);
        db.prepare(`UPDATE sales SET status='refunded', paid_amount=0, payment_status='unpaid',
          updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
          .run(createdAt, createdAt, sale.id);
      } else {
        // Release any money already allocated to the returned sale so the
        // customer keeps it as available credit instead of leaving the
        // payment locked against an invoice whose balance just decreased.
        let remainingToRelease = money(total);
        const allocations = db.prepare(`SELECT id, payment_id, amount
          FROM customer_payment_allocations
          WHERE sale_id=? AND _deleted=0
          ORDER BY created_at ASC, id ASC`).all(sale.id);
        for (const allocation of allocations) {
          if (remainingToRelease <= 0) break;
          const release = Math.min(Number(allocation.amount || 0), remainingToRelease);
          if (release <= 0) continue;
          const leftover = Number(allocation.amount || 0) - release;
          if (leftover > 0) {
            db.prepare(`UPDATE customer_payment_allocations SET amount=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
              .run(leftover, createdAt, createdAt, allocation.id);
          } else {
            db.prepare(`UPDATE customer_payment_allocations SET _deleted=1, deleted_at=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
              .run(createdAt, createdAt, createdAt, allocation.id);
          }
          remainingToRelease = money(remainingToRelease - release);
        }
        const paidAfter = Number(db.prepare('SELECT COALESCE(SUM(amount),0) total FROM customer_payment_allocations WHERE sale_id=? AND _deleted=0').get(sale.id).total || 0);
        db.prepare(`UPDATE sales SET paid_amount=?, payment_status=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
          .run(paidAfter, paidAfter <= 0 ? 'unpaid' : paidAfter < Number(sale.total) - total ? 'partial' : 'paid', createdAt, createdAt, sale.id);
        db.prepare('UPDATE customers SET balance = balance - ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(money(total), createdAt, 'pending', createdAt, sale.customer_id);
      }
    } else if (isFullCancellation) {
      db.prepare(`UPDATE sales SET status='refunded', paid_amount=0, payment_status='unpaid',
        updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
        .run(createdAt, createdAt, sale.id);
    }
    return db.prepare('SELECT * FROM sale_returns WHERE id = ?').get(returnId);
  })();
}

function cancelPurchase(db, context, payload) {
  const purchase = db.prepare('SELECT * FROM purchases WHERE id=? AND _deleted=0').get(payload.purchaseId);
  if (!purchase || purchase.status !== 'completed') err('PURCHASE_NOT_ACTIVE');
  assertContext(context, purchase.branch_id);
  const createdAt = now();
  return db.transaction(() => {
    const items = db.prepare('SELECT * FROM purchase_items WHERE purchase_id=? AND _deleted=0').all(purchase.id);
    for (const item of items) {
      if (!item.product_id) continue;
      const result = db.prepare(`UPDATE products SET stock_quantity=stock_quantity-?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=?
        WHERE id=? AND _deleted=0 AND stock_quantity>=?`).run(item.quantity, createdAt, createdAt, item.product_id, item.quantity);
      if (result.changes !== 1) err('INSUFFICIENT_STOCK_TO_CANCEL_PURCHASE');
      insertRow(db, 'inventory_movements', { id: id(), product_id: item.product_id, branch_id: purchase.branch_id, type: 'out', quantity: -Number(item.quantity), reason: `إلغاء فاتورة مشتريات ${purchase.invoice_number}`, created_by: context.id, created_at: createdAt });
    }
    const outstanding = Math.max(Number(purchase.total || 0) - Number(purchase.paid_amount || 0), 0);
    let available = Math.max(Number(purchase.paid_amount || 0), 0);
    // Preserve money already paid on a cancelled purchase. It is first
    // applied to the supplier's other invoices; the remainder is retained
    // as an available supplier credit instead of disappearing.
    const openPurchases = db.prepare(`SELECT id, total, paid_amount FROM purchases
      WHERE supplier_id=? AND branch_id=? AND id<>? AND status='completed' AND _deleted=0
      ORDER BY created_at ASC, id ASC`).all(purchase.supplier_id, purchase.branch_id, purchase.id);
    for (const target of openPurchases) {
      if (available <= 0) break;
      const due = Math.max(Number(target.total || 0) - Number(target.paid_amount || 0), 0);
      const applied = Math.min(available, due);
      if (applied <= 0) continue;
      db.prepare(`UPDATE purchases SET paid_amount=paid_amount+?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
        .run(applied, createdAt, createdAt, target.id);
      available -= applied;
    }
    if (purchase.supplier_id && available > 0) {
      insertRow(db, 'supplier_payments', { id: id(), supplier_id: purchase.supplier_id, branch_id: purchase.branch_id,
        amount: available, method: purchase.payment_method || 'cash', note: `رصيد متاح للمورد بعد إلغاء فاتورة ${purchase.invoice_number}`,
        txn_date: createdAt.slice(0, 10), created_by: context.id, created_at: createdAt });
    }
    if (purchase.supplier_id) db.prepare('UPDATE suppliers SET balance=balance-?, updated_at=?, _sync_status=\'pending\', _dirty=1, _local_updated_at=? WHERE id=?').run(outstanding + Number(purchase.paid_amount || 0), createdAt, createdAt, purchase.supplier_id);
    db.prepare(`UPDATE purchases SET status='cancelled', updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(createdAt, createdAt, purchase.id);
    return db.prepare('SELECT * FROM purchases WHERE id=?').get(purchase.id);
  })();
}

function applySupplierAvailableCredit(db, context, payload) {
  assertContext(context, payload.branchId);
  const createdAt = now();
  return db.transaction(() => {
    const credits = db.prepare(`SELECT * FROM supplier_payments WHERE supplier_id=? AND branch_id=? AND _deleted=0
      AND note LIKE 'رصيد متاح للمورد بعد إلغاء فاتورة%' ORDER BY created_at ASC, id ASC`).all(payload.supplierId, payload.branchId);
    const purchases = db.prepare(`SELECT id, total, paid_amount FROM purchases WHERE supplier_id=? AND branch_id=?
      AND status='completed' AND _deleted=0 ORDER BY created_at ASC, id ASC`).all(payload.supplierId, payload.branchId);
    let applied = 0;
    for (const credit of credits) {
      let available = Number(credit.amount || 0);
      for (const purchase of purchases) {
        if (available <= 0) break;
        const due = Math.max(Number(purchase.total || 0) - Number(purchase.paid_amount || 0), 0);
        const part = Math.min(available, due);
        if (part <= 0) continue;
        db.prepare(`UPDATE purchases SET paid_amount=paid_amount+?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(part, createdAt, createdAt, purchase.id);
        purchase.paid_amount = Number(purchase.paid_amount || 0) + part;
        available -= part; applied += part;
      }
      if (available <= 0) db.prepare(`UPDATE supplier_payments SET _deleted=1, _dirty=1, _sync_status='pending', deleted_at=?, updated_at=?, _local_updated_at=? WHERE id=?`).run(createdAt, createdAt, createdAt, credit.id);
      else db.prepare(`UPDATE supplier_payments SET amount=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(available, createdAt, createdAt, credit.id);
    }
    const remaining = Number(db.prepare(`SELECT COALESCE(SUM(amount),0) total FROM supplier_payments WHERE supplier_id=? AND branch_id=? AND _deleted=0 AND note LIKE 'رصيد متاح للمورد بعد إلغاء فاتورة%'`).get(payload.supplierId, payload.branchId).total || 0);
    return { applied, availableCredit: remaining };
  })();
}

function addCustomerPayment(db, context, payload) {
  assertContext(context, payload.branchId);
  const amount = toScaled(payload.amount, 'payment_amount'); if (amount <= 0) err('INVALID_PAYMENT_AMOUNT');
  const paymentId = payload.paymentId || id(); const createdAt = now();
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM customer_payments WHERE id = ? AND _deleted = 0').get(paymentId); if (existing) return existing;
    const sales = db.prepare("SELECT * FROM sales WHERE customer_id = ? AND branch_id = ? AND status = 'completed' AND _deleted = 0 ORDER BY created_at ASC").all(payload.customerId, payload.branchId);
    let remaining = amount;
    const allocations = [];
    for (const sale of sales) {
      const allocated = db.prepare('SELECT COALESCE(SUM(amount),0) total FROM customer_payment_allocations WHERE sale_id = ? AND _deleted = 0').get(sale.id).total;
      const available = Math.max(toScaled(sale.total) - toScaled(allocated), 0);
      const part = Math.min(available, remaining); if (part > 0) { allocations.push({ saleId: sale.id, amount: part }); remaining -= part; }
    }
    if (remaining > 0) err('PAYMENT_EXCEEDS_OUTSTANDING');
    insertRow(db, 'customer_payments', { id: paymentId, customer_id: payload.customerId, branch_id: payload.branchId, amount: fromScaled(amount), payment_method: payload.paymentMethod || 'cash', paid_at: payload.paidAt || createdAt, received_by: payload.receivedBy || context.id, notes: payload.notes || null, created_at: createdAt });
    for (const allocation of allocations) insertRow(db, 'customer_payment_allocations', { id: id(), payment_id: paymentId, sale_id: allocation.saleId, amount: fromScaled(allocation.amount), created_at: createdAt });
    for (const allocation of allocations) {
      const paid = db.prepare('SELECT COALESCE(SUM(amount),0) total FROM customer_payment_allocations WHERE sale_id = ? AND _deleted = 0').get(allocation.saleId).total;
      const sale = db.prepare('SELECT total FROM sales WHERE id = ?').get(allocation.saleId);
      db.prepare('UPDATE sales SET paid_amount = ?, payment_status = ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(paid, paid <= 0 ? 'unpaid' : toScaled(paid) < toScaled(sale.total) ? 'partial' : 'paid', createdAt, 'pending', createdAt, allocation.saleId);
    }
    if ((payload.paymentMethod || 'cash') === 'cash') {
      const openShift = db.prepare(`SELECT id FROM cash_shifts WHERE branch_id=? AND status='open' AND _deleted=0 LIMIT 1`).get(payload.branchId);
      if (!openShift) err('CASH_DRAWER_CLOSED');
      insertRow(db, 'cash_movements', {
        id: id(), shift_id: openShift.id, branch_id: payload.branchId, type: 'cash_in',
        amount: fromScaled(amount), reason: 'دفعة عميل', created_by: payload.receivedBy || context.id, created_at: createdAt
      });
    }
    db.prepare('UPDATE customers SET balance = balance - ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(fromScaled(amount), createdAt, 'pending', createdAt, payload.customerId);
    return db.prepare('SELECT * FROM customer_payments WHERE id = ?').get(paymentId);
  })();
}

function addSupplierPayment(db, context, payload) {
  assertContext(context, payload.branchId);
  const amount = toScaled(payload.amount, 'payment_amount'); if (amount <= 0) err('INVALID_PAYMENT_AMOUNT');
  const paymentId = payload.paymentId || id(); const createdAt = now();
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM supplier_payments WHERE id = ? AND _deleted = 0').get(paymentId); if (existing) return existing;
    insertRow(db, 'supplier_payments', { id: paymentId, supplier_id: payload.supplierId, branch_id: payload.branchId, amount: fromScaled(amount), method: payload.paymentMethod || 'cash', note: payload.note || null, txn_date: payload.txnDate || createdAt.slice(0, 10), created_by: payload.createdBy || context.id, created_at: createdAt });
    if ((payload.paymentMethod || 'cash') === 'cash') {
      const openShift = db.prepare(`SELECT id FROM cash_shifts WHERE branch_id=? AND status='open' AND _deleted=0 LIMIT 1`).get(payload.branchId);
      if (!openShift) err('CASH_DRAWER_CLOSED');
      insertRow(db, 'cash_movements', {
        id: id(), shift_id: openShift.id, branch_id: payload.branchId, type: 'cash_out',
        amount: fromScaled(amount), reason: 'دفعة مورد', created_by: payload.createdBy || context.id, created_at: createdAt
      });
    }
    db.prepare('UPDATE suppliers SET balance = balance - ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(fromScaled(amount), createdAt, 'pending', createdAt, payload.supplierId);
    return db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(paymentId);
  })();
}

function adjustStock(db, context, payload) {
  assertContext(context, payload.branchId);
  const qty = toScaled(payload.quantity, 'quantity');
  if (qty <= 0) err('INVALID_QUANTITY');
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(payload.productId);
  if (!product) err('PRODUCT_NOT_FOUND');
  if (context.role !== 'admin' && product.branch_id !== payload.branchId) err('branch-access-denied');
  let deltaScaled = qty;
  if (payload.type === 'out') deltaScaled = -qty;
  else if (payload.type === 'adjustment') deltaScaled = toScaled(payload.delta ?? payload.quantity, 'adjustment');
  return db.transaction(() => {
    const movementId = payload.movementId || id();
    // Idempotent replay: if this exact movement id was already applied
    // (IPC retry after a timeout, etc.), return the current stock instead
    // of re-applying the delta a second time.
    if (db.prepare('SELECT 1 FROM inventory_movements WHERE id = ? AND _deleted = 0').get(movementId)) {
      return db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity;
    }
    const result = db.prepare('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ? AND stock_quantity + ? >= 0 AND _deleted = 0').run(fromScaled(deltaScaled), now(), 'pending', now(), product.id, fromScaled(deltaScaled));
    if (result.changes !== 1) err('INSUFFICIENT_STOCK');
    insertRow(db, 'inventory_movements', { id: movementId, product_id: product.id, branch_id: payload.branchId, type: payload.type === 'adjustment' ? 'stock_count' : (deltaScaled >= 0 ? 'in' : 'out'), quantity: fromScaled(deltaScaled), reason: payload.reason || null, created_by: payload.userId || context.id, created_at: now() });
    return db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(product.id).stock_quantity;
  })();
}

function transferStock(db, context, payload) {
  if (context.role !== 'admin') err('admin-required');
  const qty = toScaled(payload.quantity, 'quantity');
  if (qty <= 0) err('invalid_quantity');
  const source = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(payload.fromProductId);
  if (!source) err('PRODUCT_NOT_FOUND');
  if (source.branch_id === payload.toBranchId) err('same_branch');
  return db.transaction(() => {
    const transferId = payload.transferId || id();
    // Idempotent replay guard, same pattern as adjustStock(): a retried
    // transfer with the same transferId must not move stock twice.
    const existingTransfer = db.prepare('SELECT * FROM stock_transfers WHERE id = ? AND _deleted = 0').get(transferId);
    if (existingTransfer) {
      return db.prepare('SELECT * FROM products WHERE id = ?').get(existingTransfer.to_product_id);
    }
    const target = db.prepare('SELECT * FROM products WHERE branch_id = ? AND ((barcode IS NOT NULL AND barcode = ?) OR name = ?) AND _deleted = 0 ORDER BY CASE WHEN barcode = ? THEN 0 ELSE 1 END LIMIT 1').get(payload.toBranchId, source.barcode || '', source.name, source.barcode || '');
    const sourceUpdate = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ? AND stock_quantity >= ? AND _deleted = 0').run(fromScaled(qty), now(), 'pending', now(), source.id, fromScaled(qty));
    if (sourceUpdate.changes !== 1) err('insufficient_stock');
    let targetProduct = target;
    if (targetProduct) {
      db.prepare('UPDATE products SET stock_quantity = stock_quantity + ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(fromScaled(qty), now(), 'pending', now(), targetProduct.id);
    } else {
      targetProduct = insertRow(db, 'products', { id: id(), branch_id: payload.toBranchId, name: source.name, name_en: source.name_en, barcode: source.barcode, category_id: source.category_id, price: source.price, cost: source.cost, stock_quantity: fromScaled(qty), low_stock_threshold: source.low_stock_threshold, unit: source.unit, image_url: source.image_url || null, is_active: 1, is_raw_material: source.is_raw_material || 0, created_at: now(), updated_at: now() });
    }
    insertRow(db, 'inventory_movements', { id: id(), product_id: source.id, branch_id: source.branch_id, type: 'transfer_out', quantity: -fromScaled(qty), reason: payload.note || 'نقل إلى فرع آخر', created_by: payload.userId || context.id, created_at: now() });
    insertRow(db, 'inventory_movements', { id: id(), product_id: targetProduct.id, branch_id: payload.toBranchId, type: 'transfer_in', quantity: fromScaled(qty), reason: payload.note || 'نقل من فرع آخر', created_by: payload.userId || context.id, created_at: now() });
    insertRow(db, 'stock_transfers', { id: transferId, from_branch_id: source.branch_id, to_branch_id: payload.toBranchId, from_product_id: source.id, to_product_id: targetProduct.id, product_name: source.name, quantity: fromScaled(qty), note: payload.note || null, created_by: payload.userId || context.id, created_at: now() });
    return targetProduct;
  })();
}

function createPurchaseReturn(db, context, payload) {
  assertContext(context, payload.branchId);
  const returnId = payload.returnId || id();
  const createdAt = now();
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM purchase_returns WHERE id = ? AND _deleted = 0').get(returnId);
    if (existing) return existing;
    const purchase = db.prepare('SELECT * FROM purchases WHERE id = ? AND _deleted = 0').get(payload.purchaseId);
    if (!purchase || purchase.status === 'cancelled') err('PURCHASE_NOT_ACTIVE');
    const sourceItems = db.prepare('SELECT * FROM purchase_items WHERE purchase_id = ? AND _deleted = 0').all(purchase.id);
    const prior = db.prepare('SELECT original_purchase_item_id, SUM(quantity) qty FROM purchase_return_items WHERE _deleted = 0 GROUP BY original_purchase_item_id').all();
    const returnedByItem = new Map(prior.map((r) => [r.original_purchase_item_id, Number(r.qty)]));
    const requested = payload.items || [];
    if (!requested.length) err('EMPTY_RETURN');
    let total = 0;
    const lines = [];
    for (const request of requested) {
      const original = sourceItems.find((item) => item.id === request.purchaseItemId);
      if (!original) err('RETURN_ITEM_NOT_FOUND');
      const qty = toScaled(request.quantity, 'return_quantity');
      const available = toScaled(original.quantity) - toScaled(returnedByItem.get(original.id) || 0);
      if (qty <= 0 || qty > available) err('RETURN_QUANTITY_EXCEEDS_PURCHASE');
      const lineTotal = money(fromScaled(multiply(fromScaled(qty), fromScaled(toScaled(original.unit_cost)))));
      total += lineTotal;
      lines.push({ id: request.returnItemId || id(), original, qty, lineTotal });
    }
    insertRow(db, 'purchase_returns', { id: returnId, original_purchase_id: purchase.id, supplier_id: purchase.supplier_id, branch_id: payload.branchId, total: money(total), status: 'completed', created_by: payload.createdBy || context.id, notes: payload.notes || null, created_at: createdAt, updated_at: createdAt });
    for (const line of lines) {
      const productId = line.original.product_id;
      if (productId) {
        const result = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity >= ? AND _deleted = 0').run(fromScaled(line.qty), productId, fromScaled(line.qty));
        if (result.changes !== 1) err('INSUFFICIENT_STOCK_FOR_PURCHASE_RETURN');
      }
      insertRow(db, 'purchase_return_items', { id: line.id, return_id: returnId, original_purchase_id: purchase.id, original_purchase_item_id: line.original.id, supplier_id: purchase.supplier_id, branch_id: payload.branchId, product_id: productId, quantity: fromScaled(line.qty), unit_cost: line.original.unit_cost, total: line.lineTotal, created_at: createdAt, updated_at: createdAt });
      if (productId) insertRow(db, 'inventory_movements', { id: line.id, product_id: productId, branch_id: payload.branchId, type: 'purchase_return', quantity: -fromScaled(line.qty), reason: `مرتجع مشتريات ${purchase.invoice_number}`, created_by: payload.createdBy || context.id, created_at: createdAt });
    }
    db.prepare('UPDATE suppliers SET balance = balance - ?, updated_at = ?, _sync_status = ?, _dirty = 1, _local_updated_at = ? WHERE id = ?').run(money(total), createdAt, 'pending', createdAt, purchase.supplier_id);
    return db.prepare('SELECT * FROM purchase_returns WHERE id = ?').get(returnId);
  })();
}

function stockLedger(db, context, payload) {
  if (context.role !== 'admin' && context.branch_id !== payload.branchId) err('branch-access-denied');
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(payload.productId); if (!product) err('PRODUCT_NOT_FOUND');
  const rows = db.prepare('SELECT * FROM inventory_movements WHERE product_id = ? AND branch_id = ? AND _deleted = 0 ORDER BY created_at ASC, id ASC').all(payload.productId, payload.branchId);
  const movementNet = rows.reduce((sum, row) => sum + toScaled(row.quantity), 0);
  let balance = toScaled(product.stock_quantity) - movementNet;
  const opening = { id: `opening:${product.id}`, product_id: product.id, branch_id: payload.branchId, type: 'opening_balance', quantity: fromScaled(balance), reason: 'الرصيد الافتتاحي/الموجود قبل السجل', created_at: rows[0]?.created_at || product.created_at, balance_before: 0, balance_after: fromScaled(balance) };
  return [opening, ...rows.map((row) => { const before = fromScaled(balance); balance += toScaled(row.quantity); return { ...row, balance_before: before, balance_after: fromScaled(balance) }; })];
}

/* -------------------- Generic Repair module -------------------- */

function generateRepairNumber(db) {
  // Fixed-width zero-padded numbers (REP-000001) so plain lexicographic
  // ORDER BY equals numeric order — no separate counter table to keep in
  // sync, same "derive next number from the max existing one" approach
  // createSale() uses for invoice numbers, just sequential instead of random.
  const row = db.prepare("SELECT repair_number FROM repair_orders WHERE repair_number LIKE 'REP-%' ORDER BY repair_number DESC LIMIT 1").get();
  let next = 1;
  if (row && row.repair_number) {
    const m = /^REP-(\d+)$/.exec(row.repair_number);
    if (m) next = parseInt(m[1], 10) + 1;
  }
  return `REP-${String(next).padStart(6, '0')}`;
}

function getRepairOrThrow(db, context, repairId, branchId) {
  const repair = db.prepare('SELECT * FROM repair_orders WHERE id = ? AND _deleted = 0').get(repairId);
  if (!repair) err('REPAIR_NOT_FOUND');
  if (context.role !== 'admin' && repair.branch_id !== (branchId || context.branch_id)) err('branch-access-denied');
  return repair;
}

function addRepairStatusHistory(db, repairId, branchId, status, changedBy, notes, createdAt) {
  insertRow(db, 'repair_status_history', { id: id(), repair_id: repairId, branch_id: branchId, status, notes: notes || null, changed_by: changedBy, created_at: createdAt });
}

// Single place that derives parts_cost/total/estimated_total/remaining_amount
// from the rows that actually exist (repair_parts_used + labor_cost/discount
// on the header + paid_amount) — every mutating repair operation below calls
// this instead of hand-computing totals, so the numbers can never drift.
function recomputeRepairTotals(db, repairId, createdAt) {
  const partsCostScaled = toScaled(db.prepare('SELECT COALESCE(SUM(total), 0) t FROM repair_parts_used WHERE repair_id = ? AND _deleted = 0').get(repairId).t);
  const repair = db.prepare('SELECT labor_cost, discount, paid_amount FROM repair_orders WHERE id = ?').get(repairId);
  const laborScaled = toScaled(repair.labor_cost || 0);
  const discountScaled = toScaled(repair.discount || 0);
  const totalScaled = Math.max(partsCostScaled + laborScaled - discountScaled, 0);
  const paidScaled = toScaled(repair.paid_amount || 0);
  const remainingScaled = Math.max(totalScaled - paidScaled, 0);
  db.prepare(`UPDATE repair_orders SET parts_cost=?, total=?, estimated_total=?, remaining_amount=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
    .run(fromScaled(partsCostScaled), money(fromScaled(totalScaled)), money(fromScaled(totalScaled)), money(fromScaled(remainingScaled)), createdAt, createdAt, repairId);
}

// Received → Inspection → Waiting Approval → In Repair → Ready → Delivered/Cancelled
function createRepairOrder(db, context, payload) {
  const branchId = payload.branchId;
  assertContext(context, branchId);
  if (!String(payload.deviceType || '').trim()) err('INVALID_REPAIR_TYPE');
  const repairId = payload.repairId || id();
  const createdAt = now();
  return db.transaction(() => {
    const existing = db.prepare('SELECT * FROM repair_orders WHERE id = ? AND _deleted = 0').get(repairId);
    if (existing) return existing;
    const repairNumber = payload.repairNumber || generateUserInvoiceNumber(db, payload.createdBy || context.id, context.role);
    const depositScaled = Math.max(toScaled(payload.depositAmount || 0), 0);
    if (payload.customerId) {
      db.prepare(`UPDATE customers SET repair_type=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=? AND _deleted=0`)
        .run(payload.deviceType, createdAt, createdAt, payload.customerId);
    }
    insertRow(db, 'repair_orders', {
      id: repairId, repair_number: repairNumber, branch_id: branchId,
      customer_id: payload.customerId || null, customer_name: payload.customerName || null, customer_phone: payload.customerPhone || null,
      device_type: payload.deviceType, device_model: payload.deviceModel || null, serial_number: payload.serialNumber || null,
      reported_issue: payload.reportedIssue || null, device_condition: payload.deviceCondition || null,
      accessories_received: payload.accessoriesReceived || null, technician_id: payload.technicianId || null,
      status: 'received', diagnosis: null, required_parts_notes: null,
      labor_cost: 0, parts_cost: 0, discount: 0, estimated_total: 0, total: 0,
      deposit_amount: fromScaled(depositScaled), paid_amount: 0, remaining_amount: 0,
      approval_status: 'pending', expected_delivery_date: payload.expectedDeliveryDate || null,
      warranty_days: 0, is_warranty_claim: 0, original_repair_id: payload.originalRepairId || null,
      notes: payload.notes || null, created_by: payload.createdBy || context.id, created_at: createdAt
    });
    addRepairStatusHistory(db, repairId, branchId, 'received', payload.createdBy || context.id, 'تم استلام الطلب', createdAt);
    if (depositScaled > 0) {
      const paymentMethod = payload.paymentMethod || 'cash';
      if (paymentMethod === 'cash') {
        const openShift = db.prepare(`SELECT id FROM cash_shifts WHERE branch_id=? AND status='open' AND _deleted=0 LIMIT 1`).get(branchId);
        if (!openShift) err('CASH_DRAWER_CLOSED');
        insertRow(db, 'cash_movements', {
          id: id(), shift_id: openShift.id, branch_id: branchId, type: 'cash_in',
          amount: fromScaled(depositScaled), reason: `عربون صيانة - ${repairNumber}`,
          created_by: payload.createdBy || context.id, created_at: createdAt
        });
      }
      insertRow(db, 'repair_payments', { id: id(), repair_id: repairId, branch_id: branchId, customer_id: payload.customerId || null, amount: fromScaled(depositScaled), payment_method: paymentMethod, payment_type: 'deposit', received_by: payload.createdBy || context.id, notes: 'عربون عند الاستلام', created_at: createdAt });
      db.prepare(`UPDATE repair_orders SET paid_amount=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(fromScaled(depositScaled), createdAt, createdAt, repairId);
      insertRow(db, 'transactions', { id: id(), type: 'income', branch_id: branchId, amount: fromScaled(depositScaled), category: 'repair_deposit', description: `عربون صيانة - ${repairNumber}`, txn_date: createdAt.slice(0, 10), created_by: payload.createdBy || context.id, created_at: createdAt });
    }
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repairId);
  })();
}

function startRepairInspection(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status !== 'received') err('INVALID_STATUS_TRANSITION');
    db.prepare(`UPDATE repair_orders SET status='inspection', technician_id=COALESCE(?, technician_id), updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(payload.technicianId || null, createdAt, createdAt, repair.id);
    addRepairStatusHistory(db, repair.id, repair.branch_id, 'inspection', payload.userId || context.id, payload.notes || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

// Replaces the repair's *planned* materials (quotation lines that have not
// deducted stock yet — stock_deducted=0) with a fresh set. Called from the
// inspection screen every time "Save Inspection & Send to Customer" is
// pressed, so the technician can freely add/remove/edit materials before
// sending the quote. Deliberately does NOT touch product stock: materials
// must come from the maintenance inventory (is_raw_material), but stock is
// only deducted once the repair is confirmed into 'in_repair' — see
// recordRepairApproval() below (spec: inventory rules).
function planRepairMaterials(db, context, repair, items, userId, createdAt) {
  // Soft-delete any previously planned (not-yet-deducted) lines so a resubmit
  // of the inspection form fully replaces the material list rather than
  // appending duplicates.
  db.prepare(`UPDATE repair_parts_used SET _deleted=1, _dirty=1, _sync_status='pending', deleted_at=?, updated_at=?, _local_updated_at=?
    WHERE repair_id=? AND stock_deducted=0 AND _deleted=0`).run(createdAt, createdAt, createdAt, repair.id);

  for (const item of items) {
    const qty = toScaled(item.quantity, 'quantity');
    if (qty <= 0) err('INVALID_QUANTITY');
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(item.productId);
    if (!product) err('PRODUCT_NOT_FOUND');
    // Only maintenance/repair materials may be attached to a repair quotation
    // — normal sale products are rejected even if the technician picks one.
    if (!product.is_raw_material) err('REPAIR_PART_MUST_BE_MATERIAL');
    if (context.role !== 'admin' && product.branch_id !== repair.branch_id) err('branch-access-denied');
    const unitCostScaled = toScaled(item.unitCost ?? product.cost ?? 0);
    const unitPriceScaled = toScaled(item.unitPrice ?? product.price ?? 0);
    const lineTotal = money(fromScaled(multiply(fromScaled(unitPriceScaled), fromScaled(qty))));
    insertRow(db, 'repair_parts_used', {
      id: item.id || id(), repair_id: repair.id, branch_id: repair.branch_id,
      product_id: product.id, product_name: product.name, quantity: fromScaled(qty),
      unit_cost: fromScaled(unitCostScaled), unit_price: fromScaled(unitPriceScaled), total: lineTotal,
      stock_deducted: 0, created_by: userId || context.id, created_at: createdAt
    });
  }
}

function submitRepairDiagnosis(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (!['received', 'inspection'].includes(repair.status)) err('INVALID_STATUS_TRANSITION');
    const laborScaled = Math.max(toScaled(payload.laborCost || 0), 0);
    const discountScaled = Math.max(toScaled(payload.discount || 0), 0);
    planRepairMaterials(db, context, repair, payload.items || [], payload.userId, createdAt);
    db.prepare(`UPDATE repair_orders SET diagnosis=?, required_parts_notes=?, labor_cost=?, discount=?, status='waiting_approval', approval_status='pending', approved_at=NULL, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(payload.diagnosis || null, payload.requiredPartsNotes || null, fromScaled(laborScaled), fromScaled(discountScaled), createdAt, createdAt, repair.id);
    // Materials + Labor - Discount, derived fresh from the rows that now
    // exist (repair_parts_used, whether planned or already deducted).
    recomputeRepairTotals(db, repair.id, createdAt);
    addRepairStatusHistory(db, repair.id, repair.branch_id, 'waiting_approval', payload.userId || context.id, payload.diagnosis || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

// Deducts real stock for every material that was planned during inspection
// but not yet taken out of inventory (stock_deducted=0) — same
// Products/inventory_movements ledger the rest of the POS uses, and the
// movement is linked back to this repair order. Stock is checked and
// deducted atomically per line so a shortfall on any single material rolls
// back the whole approval instead of leaving a half-deducted repair.
function deductPlannedRepairMaterials(db, context, repair, userId, createdAt) {
  const planned = db.prepare('SELECT * FROM repair_parts_used WHERE repair_id=? AND stock_deducted=0 AND _deleted=0').all(repair.id);
  for (const line of planned) {
    const qtyScaled = toScaled(line.quantity, 'quantity');
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(line.product_id);
    if (!product) err('PRODUCT_NOT_FOUND');
    if (!product.is_raw_material) err('REPAIR_PART_MUST_BE_MATERIAL');
    const result = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ?, updated_at=?, _sync_status=?, _dirty=1, _local_updated_at=? WHERE id=? AND stock_quantity >= ? AND _deleted=0')
      .run(fromScaled(qtyScaled), createdAt, 'pending', createdAt, product.id, fromScaled(qtyScaled));
    if (result.changes !== 1) err(`INSUFFICIENT_STOCK_FOR_PART:${product.name}`);
    db.prepare(`UPDATE repair_parts_used SET stock_deducted=1, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(createdAt, createdAt, line.id);
    insertRow(db, 'inventory_movements', { id: id(), product_id: product.id, branch_id: repair.branch_id, type: 'out', quantity: -fromScaled(qtyScaled), reason: `قطعة غيار - صيانة ${repair.repair_number}`, created_by: userId || context.id, created_at: createdAt });
  }
}

function recordRepairApproval(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status !== 'waiting_approval') err('NOT_WAITING_APPROVAL');
    const approved = !!payload.approved;
    const newStatus = approved ? 'in_repair' : 'cancelled';
    // Stock is only ever touched here, on confirmed approval — never while
    // the repair was just a quotation (inspection/waiting_approval).
    if (approved) deductPlannedRepairMaterials(db, context, repair, payload.userId, createdAt);
    db.prepare(`UPDATE repair_orders SET approval_status=?, approved_at=?, status=?, cancelled_reason=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(approved ? 'approved' : 'rejected', approved ? createdAt : null, newStatus, approved ? null : (payload.notes || 'رفض العميل الإصلاح'), createdAt, createdAt, repair.id);
    addRepairStatusHistory(db, repair.id, repair.branch_id, newStatus, payload.userId || context.id, payload.notes || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

// Extra/ad-hoc material used after the repair is already confirmed (beyond
// what was planned+deducted on the quotation at approval time) — deducts
// real stock from Products/Inventory immediately (same table, same
// inventory_movements ledger the rest of the POS uses; this is deliberately
// not a separate "repair inventory"; section 5 of the spec). Materials
// planned during inspection go through planRepairMaterials/
// deductPlannedRepairMaterials instead and must NOT be deducted twice.
function useRepairParts(db, context, payload) {
  const createdAt = now();
  const items = payload.items || [];
  if (!items.length) err('EMPTY_PARTS_LIST');
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status !== 'in_repair') err('INVALID_STATUS_FOR_PARTS');
    for (const item of items) {
      const qty = toScaled(item.quantity, 'quantity');
      if (qty <= 0) err('INVALID_QUANTITY');
      const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(item.productId);
      if (!product) err('PRODUCT_NOT_FOUND');
      if (!product.is_raw_material) err('REPAIR_PART_MUST_BE_MATERIAL');
      if (context.role !== 'admin' && product.branch_id !== repair.branch_id) err('branch-access-denied');
      const result = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ?, updated_at=?, _sync_status=?, _dirty=1, _local_updated_at=? WHERE id=? AND stock_quantity >= ? AND _deleted=0')
        .run(fromScaled(qty), createdAt, 'pending', createdAt, product.id, fromScaled(qty));
      if (result.changes !== 1) err('INSUFFICIENT_STOCK');
      const unitCostScaled = toScaled(item.unitCost ?? product.cost ?? 0);
      const unitPriceScaled = toScaled(item.unitPrice ?? product.price ?? 0);
      const lineTotal = money(fromScaled(multiply(fromScaled(unitPriceScaled), fromScaled(qty))));
      const rowId = item.id || id();
      insertRow(db, 'repair_parts_used', { id: rowId, repair_id: repair.id, branch_id: repair.branch_id, product_id: product.id, product_name: product.name, quantity: fromScaled(qty), unit_cost: fromScaled(unitCostScaled), unit_price: fromScaled(unitPriceScaled), total: lineTotal, stock_deducted: 1, created_by: payload.userId || context.id, created_at: createdAt });
      insertRow(db, 'inventory_movements', { id: rowId, product_id: product.id, branch_id: repair.branch_id, type: 'out', quantity: -fromScaled(qty), reason: `قطعة غيار - صيانة ${repair.repair_number}`, created_by: payload.userId || context.id, created_at: createdAt });
    }
    recomputeRepairTotals(db, repair.id, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}


// Retail products can be added to a repair invoice when the customer decides
// to buy an ordinary product after the maintenance is finished. They use the
// normal product stock, but remain attached to the repair invoice so the
// product sale is included in the repair total. Cash is collected through the
// existing repair payment flow and therefore reaches the open cash shift.
function addRepairRetailProducts(db, context, payload) {
  const createdAt = now();
  const items = payload.items || [];
  if (!items.length) err('EMPTY_PRODUCT_LIST');
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (!['ready', 'in_repair'].includes(repair.status)) err('INVALID_STATUS_FOR_RETAIL_PRODUCTS');

    for (const item of items) {
      const qty = toScaled(item.quantity, 'quantity');
      if (qty <= 0) err('INVALID_QUANTITY');
      const product = db.prepare('SELECT * FROM products WHERE id = ? AND _deleted = 0').get(item.productId);
      if (!product) err('PRODUCT_NOT_FOUND');
      if (context.role !== 'admin' && product.branch_id !== repair.branch_id) err('branch-access-denied');

      const result = db.prepare(
        'UPDATE products SET stock_quantity = stock_quantity - ?, updated_at=?, _sync_status=?, _dirty=1, _local_updated_at=? WHERE id=? AND stock_quantity >= ? AND _deleted=0'
      ).run(fromScaled(qty), createdAt, 'pending', createdAt, product.id, fromScaled(qty));
      if (result.changes !== 1) err('INSUFFICIENT_STOCK');

      const unitCostScaled = toScaled(item.unitCost ?? product.cost ?? 0);
      const unitPriceScaled = toScaled(item.unitPrice ?? product.price ?? 0);
      const lineTotal = money(fromScaled(multiply(fromScaled(unitPriceScaled), fromScaled(qty))));
      const rowId = item.id || id();

      insertRow(db, 'repair_parts_used', {
        id: rowId, repair_id: repair.id, branch_id: repair.branch_id,
        product_id: product.id, product_name: product.name,
        quantity: fromScaled(qty), unit_cost: fromScaled(unitCostScaled),
        unit_price: fromScaled(unitPriceScaled), total: lineTotal,
        stock_deducted: 1, line_type: 'retail_sale',
        created_by: payload.userId || context.id, created_at: createdAt
      });

      insertRow(db, 'inventory_movements', {
        id: id(), product_id: product.id, branch_id: repair.branch_id,
        type: 'out', quantity: -fromScaled(qty),
        reason: `بيع منتج - فاتورة صيانة ${repair.repair_number}`,
        created_by: payload.userId || context.id, created_at: createdAt
      });
    }

    recomputeRepairTotals(db, repair.id, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

function markRepairReady(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status !== 'in_repair') err('INVALID_STATUS_TRANSITION');
    db.prepare(`UPDATE repair_orders SET status='ready', updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(createdAt, createdAt, repair.id);
    addRepairStatusHistory(db, repair.id, repair.branch_id, 'ready', payload.userId || context.id, payload.notes || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

// Repair payments/deposits flow into transactions (finance/reports) the
// same way sales revenue does — section 6 of the spec.
function addRepairPayment(db, context, payload) {
  assertContext(context, payload.branchId);
  const amountScaled = toScaled(payload.amount, 'payment_amount');
  if (amountScaled <= 0) err('INVALID_PAYMENT_AMOUNT');
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status === 'cancelled') err('REPAIR_CANCELLED');
    const paymentId = payload.paymentId || id();
    const existing = db.prepare('SELECT * FROM repair_payments WHERE id = ? AND _deleted = 0').get(paymentId);
    if (existing) return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
    const paymentMethod = payload.paymentMethod || 'cash';
    const paymentType = payload.paymentType === 'deposit' ? 'deposit' : 'payment';
    if (paymentMethod === 'cash') {
      const openShift = db.prepare(`SELECT id FROM cash_shifts WHERE branch_id=? AND status='open' AND _deleted=0 LIMIT 1`).get(repair.branch_id);
      if (!openShift) err('CASH_DRAWER_CLOSED');
      insertRow(db, 'cash_movements', {
        id: id(), shift_id: openShift.id, branch_id: repair.branch_id, type: 'cash_in',
        amount: fromScaled(amountScaled),
        reason: `${paymentType === 'deposit' ? 'عربون صيانة' : 'دفعة صيانة'} - ${repair.repair_number}`,
        created_by: payload.userId || context.id, created_at: createdAt
      });
    }
    insertRow(db, 'repair_payments', { id: paymentId, repair_id: repair.id, branch_id: repair.branch_id, customer_id: repair.customer_id, amount: fromScaled(amountScaled), payment_method: paymentMethod, payment_type: paymentType, received_by: payload.userId || context.id, notes: payload.notes || null, created_at: createdAt });
    const newPaidScaled = toScaled(repair.paid_amount || 0) + amountScaled;
    db.prepare(`UPDATE repair_orders SET paid_amount=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(money(fromScaled(newPaidScaled)), createdAt, createdAt, repair.id);
    recomputeRepairTotals(db, repair.id, createdAt);
    insertRow(db, 'transactions', { id: id(), type: 'income', branch_id: repair.branch_id, amount: fromScaled(amountScaled), category: 'repair_revenue', description: `دفعة صيانة ${repair.repair_number}`, txn_date: createdAt.slice(0, 10), created_by: payload.userId || context.id, created_at: createdAt });
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

function deliverRepair(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (repair.status !== 'ready') err('INVALID_STATUS_TRANSITION');
    const warrantyDays = Math.max(parseInt(payload.warrantyDays, 10) || 0, 0);
    let warrantyStart = null;
    let warrantyExpiry = null;
    if (warrantyDays > 0) {
      warrantyStart = createdAt.slice(0, 10);
      const expiry = new Date(createdAt);
      expiry.setDate(expiry.getDate() + warrantyDays);
      warrantyExpiry = expiry.toISOString().slice(0, 10);
    }
    db.prepare(`UPDATE repair_orders SET status='delivered', delivered_at=?, warranty_days=?, warranty_start_date=?, warranty_expiry_date=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
      .run(createdAt, warrantyDays, warrantyStart, warrantyExpiry, createdAt, createdAt, repair.id);
    addRepairStatusHistory(db, repair.id, repair.branch_id, 'delivered', payload.userId || context.id, payload.notes || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

function cancelRepairOrder(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const repair = getRepairOrThrow(db, context, payload.repairId, payload.branchId);
    if (['delivered', 'cancelled'].includes(repair.status)) err('REPAIR_ALREADY_CLOSED');

    // Any material/retail line that already reduced stock must be restored.
    // Keep the original line for audit/history, but mark it as no longer
    // deducted so cancelled repairs no longer contribute to active material
    // revenue/cost calculations. Planned lines (stock_deducted=0) need no
    // stock movement.
    const deductedLines = db.prepare(`SELECT * FROM repair_parts_used
      WHERE repair_id=? AND stock_deducted=1 AND _deleted=0`).all(repair.id);
    for (const line of deductedLines) {
      if (!line.product_id) continue;
      db.prepare(`UPDATE products SET stock_quantity=stock_quantity+?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=? AND _deleted=0`)
        .run(line.quantity, createdAt, createdAt, line.product_id);
      insertRow(db, 'inventory_movements', {
        id: id(), product_id: line.product_id, branch_id: repair.branch_id, type: 'refund',
        quantity: Number(line.quantity), reason: `إرجاع قطع بسبب إلغاء الصيانة ${repair.repair_number}`,
        created_by: payload.userId || context.id, created_at: createdAt
      });
      db.prepare(`UPDATE repair_parts_used SET stock_deducted=0, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`)
        .run(createdAt, createdAt, line.id);
    }

    db.prepare(`UPDATE repair_orders SET status='cancelled', cancelled_reason=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=? WHERE id=?`).run(payload.reason || null, createdAt, createdAt, repair.id);
    addRepairStatusHistory(db, repair.id, repair.branch_id, 'cancelled', payload.userId || context.id, payload.reason || null, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repair.id);
  })();
}

// Device returns during its warranty window: open a fresh repair order
// pre-filled from the original device/customer and linked via
// original_repair_id + is_warranty_claim, so device history (by serial
// number, section 7) and the warranty views (section 8) can show the link.
function createWarrantyClaim(db, context, payload) {
  const createdAt = now();
  return db.transaction(() => {
    const original = db.prepare('SELECT * FROM repair_orders WHERE id = ? AND _deleted = 0').get(payload.originalRepairId);
    if (!original) err('ORIGINAL_REPAIR_NOT_FOUND');
    if (context.role !== 'admin' && original.branch_id !== payload.branchId) err('branch-access-denied');
    if (!original.warranty_expiry_date || createdAt.slice(0, 10) > original.warranty_expiry_date) err('WARRANTY_EXPIRED');
    const repairId = payload.repairId || id();
    const repairNumber = payload.repairNumber || generateUserInvoiceNumber(db, payload.createdBy || context.id, context.role);
    insertRow(db, 'repair_orders', {
      id: repairId, repair_number: repairNumber, branch_id: original.branch_id,
      customer_id: original.customer_id, customer_name: original.customer_name, customer_phone: original.customer_phone,
      device_type: original.device_type, device_model: original.device_model, serial_number: original.serial_number,
      reported_issue: payload.reportedIssue || null, device_condition: payload.deviceCondition || null,
      accessories_received: payload.accessoriesReceived || null, technician_id: payload.technicianId || null,
      status: 'received', diagnosis: null, required_parts_notes: null,
      labor_cost: 0, parts_cost: 0, discount: 0, estimated_total: 0, total: 0,
      deposit_amount: 0, paid_amount: 0, remaining_amount: 0, approval_status: 'pending',
      warranty_days: 0, is_warranty_claim: 1, original_repair_id: original.id,
      notes: payload.notes || 'مطالبة ضمان', created_by: payload.createdBy || context.id, created_at: createdAt
    });
    addRepairStatusHistory(db, repairId, original.branch_id, 'received', payload.createdBy || context.id, `مطالبة ضمان مرتبطة بالصيانة ${original.repair_number}`, createdAt);
    return db.prepare('SELECT * FROM repair_orders WHERE id=?').get(repairId);
  })();
}

module.exports = {
  createSale, createReturn, cancelPurchase, createPurchaseReturn, addCustomerPayment, addSupplierPayment,
  applyCustomerAvailableCredit, applySupplierAvailableCredit, adjustStock, transferStock, stockLedger, hardDeleteAllBusinessData,
  createRepairOrder, startRepairInspection, submitRepairDiagnosis, recordRepairApproval, useRepairParts,
  markRepairReady, addRepairPayment, deliverRepair, cancelRepairOrder, createWarrantyClaim, addRepairRetailProducts
};
