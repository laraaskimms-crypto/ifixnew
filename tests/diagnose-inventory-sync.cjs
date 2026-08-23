const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dbPath = process.argv[2];
if (!dbPath) throw new Error('database path is required');
const db = new Database(dbPath, { readonly: true });
const tables = ['branches','profiles','categories','products','customers','sales','sale_items','sale_returns','sale_return_items','purchase_returns','purchase_return_items','inventory_movements','suppliers','purchases','purchase_items','supplier_payments','customer_payments','_user_outbox','_sync_conflicts','_sync_log'];
const pending = [];
for (const table of tables) {
  try {
    const rows = db.prepare(`select _sync_status status, coalesce(_last_error,'') error, count(*) count from ${table} where _sync_status in ('pending','failed','conflict') group by _sync_status, _last_error order by count desc`).all();
    if (rows.length) pending.push({ table, rows });
  } catch (error) { pending.push({ table, error: error.message }); }
}
const products = db.prepare(`select id,name,branch_id,stock_quantity,cost,stock_quantity*cost inventory_value,_sync_status,_dirty,_last_error from products where _deleted=0 order by inventory_value desc limit 25`).all();
const totals = db.prepare(`select count(*) product_count, coalesce(sum(case when stock_quantity < 0 then 1 else 0 end),0) negative_products, coalesce(sum(stock_quantity*cost),0) inventory_value, coalesce(max(stock_quantity*cost),0) max_product_value from products where _deleted=0`).get();
const branchTotals = db.prepare(`select branch_id, count(*) product_count, coalesce(sum(stock_quantity*cost),0) inventory_value from products where _deleted=0 group by branch_id order by inventory_value desc`).all();
const stockAudit = db.prepare(`select p.id,p.name,p.stock_quantity,p.cost,p.created_at,p.updated_at,count(im.id) movement_count,coalesce(sum(im.quantity),0) movement_net,min(im.created_at) first_movement,max(im.created_at) last_movement from products p left join inventory_movements im on im.product_id=p.id and im._deleted=0 where p._deleted=0 group by p.id order by p.stock_quantity*p.cost desc limit 10`).all();
const recentLogs = db.prepare(`select table_name,record_id,operation,result,error_reason,attempt_count,occurred_at from _sync_log order by id desc limit 30`).all();
const result = { dbPath, totals, branchTotals, stockAudit, products, pending, recentLogs };
fs.writeFileSync(path.join(__dirname, 'diagnose-inventory-sync.result.json'), JSON.stringify(result, null, 2));
db.close();
