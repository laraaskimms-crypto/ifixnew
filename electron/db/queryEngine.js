const crypto = require('crypto');
const { TABLES } = require('./tableConfig');

function nowIso() {
  return new Date().toISOString();
}

function splitTopLevel(str) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of str) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseSelect(selectStr) {
  if (!selectStr || selectStr.trim() === '' || selectStr.trim() === '*') {
    return { base: ['*'], embeds: [] };
  }
  const parts = splitTopLevel(selectStr);
  const base = [];
  const embeds = [];
  for (const part of parts) {
    const m = part.match(/^([\w:]+)\((.*)\)$/s);
    if (m) {
      const [, head, inner] = m;
      let alias = head;
      let ref = head;
      if (head.includes(':')) {
        [alias, ref] = head.split(':');
      }
      embeds.push({ alias: alias.trim(), ref: ref.trim(), cols: inner.trim() || '*' });
    } else if (part !== '*') {
      base.push(part);
    } else {
      base.push('*');
    }
  }
  if (base.length === 0) base.push('*');
  return { base, embeds };
}

function resolveEmbed(tableCfg, embed) {
  if (embed.ref !== embed.alias) {
    const rel = tableCfg.relations[embed.ref];
    if (rel) return { fkColumn: embed.ref, targetTable: rel.table, alias: embed.alias, mode: 'toOne' };
  }
  for (const [fkCol, rel] of Object.entries(tableCfg.relations)) {
    if (rel.table === embed.ref || rel.as === embed.ref) {
      return { fkColumn: fkCol, targetTable: rel.table, alias: embed.alias, mode: 'toOne' };
    }
  }
  if (tableCfg.reverseRelations && tableCfg.reverseRelations[embed.ref]) {
    const rr = tableCfg.reverseRelations[embed.ref];
    return { targetTable: rr.table, fk: rr.fk, alias: embed.alias, mode: rr.mode || 'list' };
  }
  return null;
}

function coerceBooleans(tableCfg, row) {
  const out = { ...row };
  for (const key of tableCfg.booleans || []) {
    if (key in out && typeof out[key] === 'boolean') {
      out[key] = out[key] ? 1 : 0;
    }
  }
  return out;
}

function stripInternal(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (!k.startsWith('_') && k !== 'password_hash') out[k] = v;
  }
  // surface booleans back as JS booleans-ish (Postgres returns real booleans;
  // SQLite gives 0/1 — keep 0/1 for is_active-style flags since existing
  // renderer code checks `p.is_active !== false` / `!!value` which both work
  // fine with 0/1 already, so no conversion needed here).
  return out;
}

// better-sqlite3 only accepts numbers, strings, bigints, buffers, and null as
// bind parameters — a raw JS boolean throws "SQLite3 can only bind numbers,
// strings, bigints, buffers, and null". coerceBooleans() (below) already
// handles this for INSERT/UPDATE payload columns, but filter *values* passed
// to .eq()/.neq()/.in() etc. (e.g. `.eq('is_active', true)`, very common
// throughout src/lib/db/*.js) went through buildWhere() untouched and threw
// the moment any query used a boolean filter — which then propagated up as
// an uncaught rejection through any `if (error) throw error;` caller and
// broke the whole page's data load.
function toBindValue(val) {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val === undefined) return null;
  return val;
}

function buildWhere(tableCfg, filters, orClause, includeDeleted) {
  const clauses = [];
  const params = [];

  if (!includeDeleted) clauses.push('_deleted = 0');

  for (const f of filters || []) {
    if (f.op === 'eq') { clauses.push(`${f.col} = ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'neq') { clauses.push(`${f.col} != ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'gte') { clauses.push(`${f.col} >= ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'lte') { clauses.push(`${f.col} <= ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'gt') { clauses.push(`${f.col} > ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'lt') { clauses.push(`${f.col} < ?`); params.push(toBindValue(f.val)); }
    else if (f.op === 'ilike') { clauses.push(`${f.col} LIKE ? COLLATE NOCASE`); params.push(String(f.val).replace(/%/g, '%')); }
    else if (f.op === 'in') { clauses.push(`${f.col} IN (${f.val.map(() => '?').join(',')})`); params.push(...f.val.map(toBindValue)); }
  }

  if (orClause) {
    const orParts = orClause.split(',').map((c) => c.trim()).filter(Boolean);
    const orSql = [];
    for (const part of orParts) {
      const [col, op, ...rest] = part.split('.');
      const val = rest.join('.');
      if (op === 'ilike') { orSql.push(`${col} LIKE ? COLLATE NOCASE`); params.push(val); }
      else if (op === 'eq') { orSql.push(`${col} = ?`); params.push(val); }
    }
    if (orSql.length) clauses.push(`(${orSql.join(' OR ')})`);
  }

  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

class QueryEngine {
  constructor(db) {
    this.db = db;
    this.context = null;
  }

  setContext(profile) {
    this.context = profile || null;
  }

  scopedFilters(desc, tableCfg) {
    const filters = [...(desc.filters || [])];
    if (!this.context || this.context.role === 'admin' || !tableCfg.branchColumn) return { filters, error: null };
    const branchId = this.context.branch_id;
    if (!branchId) return { filters, error: { message: 'branch-access-denied' } };
    const existing = filters.find((f) => f.col === tableCfg.branchColumn && f.op === 'eq');
    if (existing && existing.val !== branchId) return { filters, error: { message: 'branch-access-denied' } };
    if (!existing) filters.push({ col: tableCfg.branchColumn, op: 'eq', val: branchId });
    return { filters, error: null };
  }

  scopedRow(tableCfg, row) {
    const next = { ...row };
    if (!this.context || this.context.role === 'admin' || !tableCfg.branchColumn) return { row: next, error: null };
    const branchId = this.context.branch_id;
    if (!branchId) return { row: next, error: { message: 'branch-access-denied' } };
    if (next[tableCfg.branchColumn] && next[tableCfg.branchColumn] !== branchId) return { row: next, error: { message: 'branch-access-denied' } };
    next[tableCfg.branchColumn] = branchId;
    return { row: next, error: null };
  }

  // ---------------------------------------------------------------- SELECT
  runSelect(desc) {
    const tableCfg = TABLES[desc.table];
    if (!tableCfg) return { data: null, error: { message: `Unknown table: ${desc.table}` } };

    const { base, embeds } = parseSelect(desc.selectStr);
    const cols = base.includes('*') ? '*' : base.join(', ');
    const scoped = this.scopedFilters(desc, tableCfg);
    if (scoped.error) return { data: null, error: scoped.error };
    const { sql: whereSql, params } = buildWhere(tableCfg, scoped.filters, desc.orClause, false);

    let orderSql = '';
    if (desc.order) {
      orderSql = ` ORDER BY ${desc.order.col} ${desc.order.ascending === false ? 'DESC' : 'ASC'}`;
    }
    let limitSql = '';
    if (desc.limit) limitSql = ` LIMIT ${Number(desc.limit)}`;

    const sql = `SELECT ${cols} FROM ${desc.table} ${whereSql}${orderSql}${limitSql}`;
    let rows;
    try {
      rows = this.db.prepare(sql).all(...params);
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }

    if (embeds.length) this.attachEmbeds(rows, tableCfg, embeds);

    const cleaned = rows.map(stripInternal);

    if (desc.single) {
      if (cleaned.length !== 1) return { data: null, error: cleaned.length === 0 ? { message: 'No rows found', code: 'PGRST116' } : { message: 'Multiple rows found' } };
      return { data: cleaned[0], error: null };
    }
    if (desc.maybeSingle) {
      return { data: cleaned[0] || null, error: null };
    }
    return { data: cleaned, error: null };
  }

  attachEmbeds(rows, tableCfg, embeds) {
    const cache = new Map();
    for (const embed of embeds) {
      const resolved = resolveEmbed(tableCfg, embed);
      if (!resolved) continue;

      if (resolved.mode === 'count') {
        for (const row of rows) {
          const key = `count:${resolved.targetTable}:${resolved.fk}:${row.id}`;
          let count = cache.get(key);
          if (count === undefined) {
            const r = this.db
              .prepare(`SELECT COUNT(*) as c FROM ${resolved.targetTable} WHERE ${resolved.fk} = ? AND _deleted = 0`)
              .get(row.id);
            count = r ? r.c : 0;
            cache.set(key, count);
          }
          row[embed.alias] = [{ count }];
        }
        continue;
      }

      if (resolved.mode === 'list') {
        const { base: subBase } = parseSelect(embed.cols);
        const subCols = subBase.includes('*') ? '*' : subBase.join(', ');
        for (const row of rows) {
          const key = `list:${resolved.targetTable}:${subCols}:${resolved.fk}:${row.id}`;
          let list = cache.get(key);
          if (list === undefined) {
            list = this.db
              .prepare(`SELECT ${subCols} FROM ${resolved.targetTable} WHERE ${resolved.fk} = ? AND _deleted = 0 ORDER BY created_at ASC`)
              .all(row.id)
              .map(stripInternal);
            cache.set(key, list);
          }
          row[embed.alias] = list;
        }
        continue;
      }

      // toOne relation
      const { base: subBase } = parseSelect(embed.cols);
      const subCols = subBase.includes('*') ? '*' : subBase.join(', ');
      for (const row of rows) {
        const fkVal = row[resolved.fkColumn];
        if (!fkVal) { row[embed.alias] = null; continue; }
        const key = `one:${resolved.targetTable}:${subCols}:${fkVal}`;
        let val = cache.get(key);
        if (val === undefined) {
          try {
            val = this.db
              .prepare(`SELECT ${subCols} FROM ${resolved.targetTable} WHERE id = ? AND _deleted = 0`)
              .get(fkVal) || null;
          } catch {
            val = null;
          }
          cache.set(key, val);
        }
        row[embed.alias] = val ? stripInternal(val) : null;
      }
    }
  }

  // ---------------------------------------------------------------- INSERT
  runInsert(desc) {
    const tableCfg = TABLES[desc.table];
    if (!tableCfg) return { data: null, error: { message: `Unknown table: ${desc.table}` } };

    const rowsIn = Array.isArray(desc.payload) ? desc.payload : [desc.payload];
    const insertedIds = [];
    const ts = nowIso();

    const txn = this.db.transaction(() => {
      for (const rawRow of rowsIn) {
        const scoped = this.scopedRow(tableCfg, rawRow);
        if (scoped.error) throw new Error(scoped.error.message);
        let row = coerceBooleans(tableCfg, scoped.row);
        row.id = row.id || crypto.randomUUID();
        // Inserts are idempotent by stable primary key. This matters when a
        // renderer retries after a timeout: the local commit must not create
        // a second invoice, movement, or user.
        const alreadyThere = this.db.prepare(`SELECT id FROM ${desc.table} WHERE id = ?`).get(row.id);
        if (alreadyThere) {
          insertedIds.push(row.id);
          continue;
        }
        if (tableCfg.columns.includes('created_at') && !row.created_at) row.created_at = ts;
        if (tableCfg.touchUpdatedAt && tableCfg.columns.includes('updated_at')) row.updated_at = ts;
        if (desc.table === 'sales' && !row.invoice_number) {
          const day = ts.slice(0, 10).replace(/-/g, '');
          row.invoice_number = `INV-${day}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        }
        if (desc.table === 'purchases' && !row.invoice_number) {
          // The cloud schema requires a unique, non-null purchase invoice
          // number. Generate it locally as well so offline-created invoices
          // can be pushed to Supabase without violating that constraint.
          const day = ts.slice(0, 10).replace(/-/g, '');
          row.invoice_number = `PUR-${day}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        }

        // Any legacy renderer path that inserts a sale item directly still
        // gets the same atomic fixed-point stock guard as the cashier's
        // business operation. The UPDATE predicate is the lock/compare step;
        // a zero-row result aborts the surrounding SQLite transaction.
        if (desc.table === 'sale_items' && row.product_id) {
          const qty = Number(row.quantity);
          if (!(Number.isFinite(qty) && qty > 0)) throw new Error('INVALID_QUANTITY');
          const stockUpdate = this.db.prepare('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity >= ? AND _deleted = 0').run(qty, row.product_id, qty);
          if (stockUpdate.changes !== 1) throw new Error('INSUFFICIENT_STOCK');
        }
        if (desc.table === 'purchase_items' && row.product_id) {
          const qty = Number(row.quantity);
          if (!(Number.isFinite(qty) && qty > 0)) throw new Error('INVALID_QUANTITY');
          this.db.prepare('UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ? AND _deleted = 0').run(qty, row.product_id);
        }

        const cols = tableCfg.columns.filter((c) => row[c] !== undefined);
        const placeholders = cols.map(() => '?').join(', ');
        const values = cols.map((c) => (row[c] === undefined ? null : row[c]));

        const allCols = [...cols, '_sync_status', '_dirty', '_local_updated_at'];
        const allPlaceholders = [...cols.map(() => '?'), '?', '?', '?'];
        const allValues = [...values, 'pending', 1, ts];

        this.db
          .prepare(`INSERT INTO ${desc.table} (${allCols.join(', ')}) VALUES (${allPlaceholders.join(', ')})`)
          .run(...allValues);

        insertedIds.push(row.id);

        // Mirrors the Postgres "handle_sale_item_insert" trigger: decrement the
        // product's stock immediately for instant offline UI feedback, WITHOUT
        // marking that products row dirty — the remote trigger will apply the
        // identical decrement once this sale_item syncs up, and the next PULL
        // brings the authoritative server-computed stock back down to every
        // device. Marking it dirty here would double-apply the decrement
        // remotely (once from our push, once from the trigger).
        // The legacy renderer owns movement creation after the item insert.
        // The new cashier uses businessOperations.createSale(), which creates
        // the item and its stable movement in one transaction. Do not add a
        // second generic movement here.

        // Mirrors the Postgres "handle_purchase_item_insert" trigger: increase
        // the product's stock immediately for instant offline UI feedback,
        // same non-dirty-marking rationale as the sale_items mirror above.
      }
    });

    try {
      txn();
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }

    return this.returnAfterWrite(desc, tableCfg, insertedIds);
  }

  // ---------------------------------------------------------------- UPDATE
  runUpdate(desc) {
    const tableCfg = TABLES[desc.table];
    if (!tableCfg) return { data: null, error: { message: `Unknown table: ${desc.table}` } };

    const ts = nowIso();
    const scopedRow = this.scopedRow(tableCfg, desc.payload || {});
    if (scopedRow.error) return { data: null, error: scopedRow.error };
    let payload = coerceBooleans(tableCfg, scopedRow.row);
    if (tableCfg.touchUpdatedAt && tableCfg.columns.includes('updated_at')) payload.updated_at = ts;

    const setCols = tableCfg.columns.filter((c) => payload[c] !== undefined);
    const setSql = [...setCols.map((c) => `${c} = ?`), '_sync_status = ?', '_dirty = ?', '_local_updated_at = ?'];
    const setValues = [...setCols.map((c) => payload[c]), 'pending', 1, ts];

    const scoped = this.scopedFilters(desc, tableCfg);
    if (scoped.error) return { data: null, error: scoped.error };
    const { sql: whereSql, params: whereParams } = buildWhere(tableCfg, scoped.filters, desc.orClause, false);
    if (!whereSql) return { data: null, error: { message: 'Refusing to UPDATE without a WHERE filter' } };

    // capture ids affected before updating (needed to re-fetch afterwards)
    let ids = [];
    try {
      const idRows = this.db.prepare(`SELECT id FROM ${desc.table} ${whereSql}`).all(...whereParams);
      ids = idRows.map((r) => r.id);
      this.db.prepare(`UPDATE ${desc.table} SET ${setSql.join(', ')} ${whereSql}`).run(...setValues, ...whereParams);
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }

    return this.returnAfterWrite(desc, tableCfg, ids);
  }

  // ---------------------------------------------------------------- UPSERT
  runUpsert(desc) {
    const tableCfg = TABLES[desc.table];
    if (!tableCfg) return { data: null, error: { message: `Unknown table: ${desc.table}` } };

    const rowsIn = Array.isArray(desc.payload) ? desc.payload : [desc.payload];
    const conflictCols = (desc.upsertConflict || 'id').split(',').map((s) => s.trim());
    const ts = nowIso();
    const affectedIds = [];

    const txn = this.db.transaction(() => {
      for (const rawRow of rowsIn) {
        const scoped = this.scopedRow(tableCfg, rawRow);
        if (scoped.error) throw new Error(scoped.error.message);
        const row = coerceBooleans(tableCfg, scoped.row);
        const whereParts = conflictCols.map((c) => `${c} = ?`).join(' AND ');
        const whereVals = conflictCols.map((c) => row[c]);
        const existing = this.db
          .prepare(`SELECT id FROM ${desc.table} WHERE ${whereParts} AND _deleted = 0`)
          .get(...whereVals);

        if (existing) {
          const setCols = tableCfg.columns.filter((c) => row[c] !== undefined && c !== 'id');
          const setSql = [...setCols.map((c) => `${c} = ?`), '_sync_status = ?', '_dirty = ?', '_deleted = 0', 'deleted_at = NULL', '_local_updated_at = ?'];
          const setValues = [...setCols.map((c) => row[c]), 'pending', 1, ts];
          this.db.prepare(`UPDATE ${desc.table} SET ${setSql.join(', ')} WHERE id = ?`).run(...setValues, existing.id);
          affectedIds.push(existing.id);
        } else {
          const id = row.id || crypto.randomUUID();
          const fullRow = { ...row, id };
          if (tableCfg.columns.includes('created_at') && !fullRow.created_at) fullRow.created_at = ts;
          const cols = tableCfg.columns.filter((c) => fullRow[c] !== undefined);
          const allCols = [...cols, '_sync_status', '_dirty', '_local_updated_at'];
          const allValues = [...cols.map((c) => fullRow[c]), 'pending', 1, ts];
          this.db
            .prepare(`INSERT INTO ${desc.table} (${allCols.join(', ')}) VALUES (${allCols.map(() => '?').join(', ')})`)
            .run(...allValues);
          affectedIds.push(id);
        }
      }
    });

    try {
      txn();
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }

    return this.returnAfterWrite(desc, tableCfg, affectedIds);
  }

  // ---------------------------------------------------------------- DELETE
  runDelete(desc) {
    const tableCfg = TABLES[desc.table];
    if (!tableCfg) return { data: null, error: { message: `Unknown table: ${desc.table}` } };

    const ts = nowIso();
    const scoped = this.scopedFilters(desc, tableCfg);
    if (scoped.error) return { data: null, error: scoped.error };
    const { sql: whereSql, params } = buildWhere(tableCfg, scoped.filters, desc.orClause, false);
    if (!whereSql) return { data: null, error: { message: 'Refusing to DELETE without a WHERE filter' } };

    try {
      // Keep a local tombstone. The sync engine publishes deleted_at as an
      // UPDATE, so other devices can learn about the deletion instead of
      // resurrecting a row that simply disappeared from a remote query.
      this.db
        .prepare(`UPDATE ${desc.table} SET _deleted = 1, deleted_at = ?, updated_at = ?, _sync_status = 'pending', _dirty = 1, _local_updated_at = ? ${whereSql}`)
        .run(ts, ts, ts, ...params);
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }
    return { data: null, error: null };
  }

  returnAfterWrite(desc, tableCfg, ids) {
    if (!ids.length) return { data: desc.single || desc.maybeSingle ? null : [], error: null };
    const placeholders = ids.map(() => '?').join(', ');
    let rows;
    try {
      rows = this.db.prepare(`SELECT * FROM ${desc.table} WHERE id IN (${placeholders})`).all(...ids);
    } catch (err) {
      return { data: null, error: { message: err.message } };
    }
    if (desc.selectStr) {
      const { embeds } = parseSelect(desc.selectStr);
      if (embeds.length) this.attachEmbeds(rows, tableCfg, embeds);
    }
    const cleaned = rows.map(stripInternal);
    if (desc.single) {
      return cleaned.length === 1 ? { data: cleaned[0], error: null } : { data: null, error: { message: 'No rows found' } };
    }
    if (desc.maybeSingle) {
      return { data: cleaned[0] || null, error: null };
    }
    return { data: cleaned, error: null };
  }

  execute(desc) {
    switch (desc.action) {
      case 'select': return this.runSelect(desc);
      case 'insert': return this.runInsert(desc);
      case 'update': return this.runUpdate(desc);
      case 'upsert': return this.runUpsert(desc);
      case 'delete': return this.runDelete(desc);
      default: return { data: null, error: { message: `Unknown action: ${desc.action}` } };
    }
  }
}

module.exports = { QueryEngine };
