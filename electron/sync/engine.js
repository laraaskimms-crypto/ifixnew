const { createClient } = require('@supabase/supabase-js');
if (typeof global.WebSocket === 'undefined') global.WebSocket = require('ws');

const { TABLES, SYNC_ORDER, FULL_REFRESH_TABLES, WATERMARK_COLUMN } = require('../db/tableConfig');
const { getUserOutboxRows, decryptPassword } = require('../auth/localAuth');
const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_PROJECT_REF, SYSTEM_ID } = require('../config');
const { getLocalProjectIdentity, getLocalResetGeneration, setLocalResetGeneration } = require('../projectIdentity');

// Business tables wiped locally when this device discovers a newer reset
// generation than the one it last saw. Mirrors the table list tombstoned
// by public.perform_hard_reset() (sql/migration_v36_reset_generation_hardening.sql)
// minus tables that don't exist in every local schema version -- each
// DELETE below is best-effort so an older local schema missing one of
// these tables never aborts the reset.
const RESET_WIPE_TABLES = [
  'repair_notifications', 'repair_photos', 'repair_status_history', 'repair_payments',
  'repair_parts_used', 'repair_orders',
  'customer_payment_allocations', 'customer_payments', 'cash_movements', 'cash_shifts',
  'employee_transactions',
  'supplier_payments', 'purchase_return_items', 'purchase_returns', 'purchase_items', 'purchases',
  'sale_return_items', 'sale_returns', 'sale_items', 'invoices', 'sales', 'inventory_movements',
  'stock_transfers', 'transactions'
];

const PUSH_BATCH = 200;
const PULL_BATCH = 500;
const POLL_INTERVAL_MS = 6000;
// The identity gate is now the safety boundary. Sync is enabled by default;
// an operator can still pause it explicitly during an incident.
const AUTO_SYNC_PAUSED = process.env.PES_SYNC_PAUSED === 'true';

class SyncEngine {
  constructor(db, onStatusChange) {
    this.db = db;
    this.onStatusChange = onStatusChange || (() => {});
    this.supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: true }
    });
    this.online = false;
    this.syncing = false;
    this.timer = null;
    this.hasSession = false;
    this.lastError = null;
    this.lastSyncAt = null;
    this.syncPaused = false;
    this.critical = false;
  }

  start() {
    if (AUTO_SYNC_PAUSED) {
      this.syncPaused = true;
      this.online = false;
      this.lastError = 'automatic-sync-paused-project-isolation-investigation';
      this.emitStatus({ syncPaused: true, state: 'paused' });
      return;
    }
    this.syncPaused = false;
    this.tick();
    this.timer = setInterval(() => this.tick(), POLL_INTERVAL_MS);
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  async setSession(session) {
    if (!session) {
      this.hasSession = false;
      this.online = false;
      this.syncPaused = false;
      this.critical = false;
      this.lastError = null;
      this.emitStatus();
      return;
    }
    try {
      const { error } = await this.supabase.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
      if (error) throw error;
      this.hasSession = true;
    } catch (err) {
      this.hasSession = false;
      this.lastError = err?.message || String(err);
      this.emitStatus({ state: 'error' });
    }
  }

  emitStatus(extra = {}) {
    const state = this.syncPaused
      ? 'paused'
      : this.syncing
        ? 'syncing'
        : this.lastError && this.hasSession
          ? 'error'
          : this.online
            ? 'online'
            : 'offline';
    this.onStatusChange({
      state,
      online: this.online,
      pendingCount: this.countPending(),
      lastError: this.lastError || null,
      lastSyncAt: this.lastSyncAt,
      syncPaused: this.syncPaused,
      critical: this.critical,
      ...extra
    });
  }

  reportAuthError({ endpoint, httpCode, errorCode, message, userId, username } = {}) {
    const safeMessage = String(message || 'authentication-failed').slice(0, 240);
    const detail = [
      endpoint || '/auth/v1/token?grant_type=password',
      httpCode ? `HTTP ${httpCode}` : null,
      errorCode || null,
      safeMessage
    ].filter(Boolean).join(' | ');
    this.lastError = `AUTH_LOGIN_FAILED: ${detail}`;
    this.log('auth', userId || username || null, 'LOGIN', 'error', detail, 1);
    this.emitStatus({ state: 'error' });
  }

  countPending() {
    let total = 0;
    for (const table of SYNC_ORDER) {
      try { total += this.db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE _sync_status IN ('pending','failed','conflict')`).get().c; } catch { /* startup */ }
    }
    try { total += this.db.prepare('SELECT COUNT(*) AS c FROM _user_outbox').get().c; } catch { /* startup */ }
    return total;
  }

  async checkConnectivity() {
    if (!this.hasSession) { this.lastError = null; return false; }
    try {
      const { error } = await this.supabase.from('branches').select('id').limit(1);
      if (error) throw error;
      this.lastError = null;
      return true;
    } catch (err) {
      this.lastError = err?.message || String(err);
      return false;
    }
  }

  async verifyProjectIdentity() {
    const local = getLocalProjectIdentity(this.db);
    if (local.system_id !== SYSTEM_ID || local.project_ref !== SUPABASE_PROJECT_REF) {
      throw new Error('PROJECT_IDENTITY_MISMATCH_LOCAL');
    }
    // Split into two queries on purpose: system_id/project_ref must always
    // be selectable (they exist since v19) and a failure here is a real,
    // critical identity mismatch that should stop sync. reset_generation
    // is new in v36 -- if that migration hasn't been applied to this
    // Supabase project yet, selecting it would error and must NOT be
    // treated as a critical identity failure (that would pause sync on
    // every device the moment the new engine.js ships, before anyone
    // gets a chance to run the migration).
    const { data, error } = await this.supabase
      .from('system_identity')
      .select('system_id,project_ref')
      .eq('singleton_id', 1)
      .maybeSingle();
    if (error) throw new Error(`PROJECT_IDENTITY_UNAVAILABLE:${error.message || error}`);
    if (!data || data.system_id !== SYSTEM_ID || data.project_ref !== SUPABASE_PROJECT_REF) {
      throw new Error('PROJECT_IDENTITY_MISMATCH_CLOUD');
    }
    try {
      const { data: genRow, error: genError } = await this.supabase
        .from('system_identity')
        .select('reset_generation')
        .eq('singleton_id', 1)
        .maybeSingle();
      // Missing column (migration_v36 not applied yet), missing row, or
      // any other read failure here just means "no reset mechanism
      // installed yet" -- not a project-identity mismatch, so it's caught
      // and swallowed here instead of propagating out of this function.
      this._cloudResetGeneration = (!genError && genRow?.reset_generation != null) ? Number(genRow.reset_generation) : null;
    } catch {
      this._cloudResetGeneration = null;
    }
    return true;
  }

  // Discards any not-yet-pushed local changes and wipes local business
  // data when the cloud has moved to a newer reset generation than this
  // device has seen. Must run BEFORE pushUsers/pushAll on every tick so a
  // stale offline device never resurrects pre-reset data on other
  // devices, and BEFORE pullAll so the device doesn't briefly show
  // pre-reset rows it is about to delete anyway.
  applyResetGenerationIfStale() {
    if (this._cloudResetGeneration == null) return; // v36 not installed on cloud yet
    const localGen = getLocalResetGeneration(this.db);
    if (this._cloudResetGeneration <= localGen) return;
    this.db.transaction(() => {
      for (const table of RESET_WIPE_TABLES) {
        try { this.db.prepare(`DELETE FROM ${table}`).run(); } catch { /* table may not exist on this schema version */ }
      }
      try { this.db.prepare('DELETE FROM _sync_meta').run(); } catch { /* ignore */ }
      try { this.db.prepare('DELETE FROM _sync_conflicts').run(); } catch { /* ignore */ }
      setLocalResetGeneration(this.db, this._cloudResetGeneration);
    })();
    this.log(null, null, 'HARD_RESET_ADOPTED', 'success', `generation=${this._cloudResetGeneration}`, 1);
  }

  // Admin-triggered, online-only hard reset. Bumps the authoritative cloud
  // generation via the SECURITY DEFINER RPC (which also tombstones cloud
  // rows), then applies the same wipe locally so this device does not have
  // to wait for its own next pull to see the result.
  async performHardReset(reason) {
    if (!this.hasSession) throw new Error('HARD_RESET_REQUIRES_ONLINE_CONNECTION');
    const { data, error } = await this.supabase.rpc('perform_hard_reset', { p_reason: reason || null });
    if (error) throw new Error(`HARD_RESET_FAILED:${error.message || error}`);
    const row = Array.isArray(data) ? data[0] : data;
    const newGeneration = Number(row?.new_generation);
    if (!newGeneration) throw new Error('HARD_RESET_FAILED:no-generation-returned');
    this._cloudResetGeneration = newGeneration;
    this.applyResetGenerationIfStale();
    return { generation: newGeneration };
  }

  async tick() {
    if (AUTO_SYNC_PAUSED) {
      this.syncPaused = true;
      this.online = false;
      this.lastError = 'automatic-sync-paused-project-isolation-investigation';
      this.emitStatus({ syncPaused: true, state: 'paused' });
      return;
    }
    this.syncPaused = false;
    if (this.syncing) return;
    try {
      await this.verifyProjectIdentity();
    } catch (err) {
      this.online = false;
      this.syncPaused = true;
      this.critical = true;
      this.lastError = `CRITICAL_SYNC_STOP:${err?.message || String(err)}`;
      this.emitStatus({ syncPaused: true, critical: true, state: 'paused' });
      return;
    }
    this.critical = false;
    const wasOnline = this.online;
    this.online = await this.checkConnectivity();
    if (!this.online) { this.emitStatus(); return; }
    this.syncing = true;
    this.emitStatus();
    try {
      // A hard reset elsewhere bumps the cloud generation. Adopt it (and
      // discard/never-push this device's pre-reset dirty rows) before any
      // pull or push happens this tick -- otherwise a stale offline
      // device would push its old data back and resurrect it.
      this.applyResetGenerationIfStale();
      // Pull before push. This is an important conflict-safety rule:
      // if another device changed a row while this device was offline,
      // pulling first lets upsertLocalFromRemote mark the local dirty row
      // as a conflict instead of allowing a stale local write to overwrite
      // the newer remote value.
      await this.pullAll();
      await this.pushUsers();
      await this.pushAll();
      this.reconcileLedgerBalances();
      this.lastSyncAt = new Date().toISOString();
    } catch (err) {
      this.lastError = err?.message || String(err);
    } finally {
      this.syncing = false;
      this.emitStatus({ justReconnected: !wasOnline });
    }
  }

  forceSync() { return this.tick(); }

  log(tableName, recordId, operation, result, errorReason = null, attemptCount = 1) {
    try {
      this.db.prepare('INSERT INTO _sync_log(table_name,record_id,operation,attempt_count,result,error_reason,occurred_at) VALUES(?,?,?,?,?,?,?)')
        .run(tableName, recordId || null, operation, attemptCount, result, errorReason, new Date().toISOString());
    } catch { /* diagnostics must never break a business transaction */ }
  }

  async pushUsers() {
    let rows;
    try { rows = getUserOutboxRows(this.db); } catch { return; }
    for (const row of rows) {
      try {
        if (row.operation === 'delete') {
          const { error } = await this.supabase.rpc('delete_pos_user', { p_user_id: row.user_id });
          if (error) throw error;
        } else {
          const password = row.password_ciphertext ? decryptPassword(row.password_ciphertext) : null;
          const { error } = await this.supabase.rpc('provision_pos_user', {
            p_user_id: row.user_id,
            p_username: row.username,
            p_email: row.auth_email,
            p_password: password,
            p_full_name: row.full_name || '',
            p_role: row.role || 'cashier',
            p_branch_id: row.branch_id || null,
            p_is_active: row.is_active !== 0,
            p_is_owner_admin: row.is_owner_admin === 1,
            p_allowed_routes: row.allowed_routes ? JSON.parse(row.allowed_routes) : null,
            p_invoice_prefix: row.invoice_prefix || null
          });
          if (error) throw error;
        }
        this.db.transaction(() => {
          this.db.prepare(`UPDATE profiles SET _sync_status='synced', _dirty=0, _retry_count=0, _last_error=NULL WHERE id=?`).run(row.user_id);
          this.db.prepare('DELETE FROM _user_outbox WHERE user_id=?').run(row.user_id);
        })();
        this.log('profiles', row.user_id, row.operation === 'delete' ? 'DELETE' : 'UPSERT', 'success', null, row.attempt_count + 1);
      } catch (err) {
        const message = String(err?.message || err);
        this.db.prepare('UPDATE _user_outbox SET attempt_count=attempt_count+1, last_error=?, updated_at=? WHERE user_id=?').run(message, new Date().toISOString(), row.user_id);
        this.db.prepare(`UPDATE profiles SET _sync_status='failed', _retry_count=_retry_count+1, _last_error=? WHERE id=?`).run(message, row.user_id);
        this.lastError = `user ${row.user_id}: ${message}`;
        this.log('profiles', row.user_id, row.operation === 'delete' ? 'DELETE' : 'UPSERT', 'error', message, row.attempt_count + 1);
      }
    }
  }

  async pushAll() { for (const table of SYNC_ORDER) await this.pushTable(table); }

  async pushTable(table) {
    const cfg = TABLES[table];
    let rows;
    try { rows = this.db.prepare(`SELECT * FROM ${table} WHERE _sync_status IN ('pending','failed') LIMIT ?`).all(PUSH_BATCH); } catch { return; }
    for (const row of rows) {
      if (table === 'profiles' && this.db.prepare('SELECT 1 FROM _user_outbox WHERE user_id=?').get(row.id)) continue;
      const plain = {};
      for (const col of cfg.columns) if (row[col] !== undefined) plain[col] = this.toRemoteValue(cfg, col, row[col]);
      try {
        if (row._deleted === 1 || row.deleted_at) {
          const { error } = await this.supabase.from(table).update({ deleted_at: row.deleted_at || new Date().toISOString(), updated_at: row.updated_at || new Date().toISOString() }).eq('id', row.id);
          if (error) throw error;
        } else {
          const { error } = await this.supabase.from(table).upsert(plain, { onConflict: 'id' });
          if (error) throw error;
        }
        this.db.prepare(`UPDATE ${table} SET _sync_status='synced', _dirty=0, _retry_count=0, _last_error=NULL WHERE id=?`).run(row.id);
        this.log(table, row.id, row._deleted === 1 || row.deleted_at ? 'DELETE' : 'UPSERT', 'success', null, row._retry_count + 1);
      } catch (err) {
        const message = String(err?.message || err);
        this.db.prepare(`UPDATE ${table} SET _sync_status='failed', _retry_count=_retry_count+1, _last_error=? WHERE id=?`).run(message, row.id);
        this.lastError = `push ${table} (${row.id}): ${message}`;
        this.log(table, row.id, row._deleted === 1 || row.deleted_at ? 'DELETE' : 'UPSERT', 'error', message, row._retry_count + 1);
      }
    }
  }

  toRemoteValue(cfg, col, val) { return cfg.booleans?.includes(col) ? (val === 1 || val === true) : val; }

  reconcileLedgerBalances() {
    const now = new Date().toISOString();
    try {
      const customers = this.db.prepare(`SELECT id FROM customers WHERE _deleted=0`).all();
      for (const { id } of customers) {
        const row = this.db.prepare(`SELECT
          COALESCE((SELECT SUM(total) FROM sales WHERE customer_id=? AND status='completed' AND _deleted=0),0) sales_total,
          COALESCE((SELECT SUM(r.total) FROM sale_returns r JOIN sales s ON s.id=r.original_sale_id
            WHERE r.customer_id=? AND r.status='completed' AND r._deleted=0 AND s.status='completed' AND s._deleted=0),0) return_total,
          COALESCE((SELECT SUM(amount) FROM customer_payments WHERE customer_id=? AND _deleted=0),0) payments_total,
          COALESCE((SELECT COUNT(*) FROM sales WHERE customer_id=? AND status='completed' AND _deleted=0),0) visits`).get(id,id,id,id);
        const balance = Number(row.sales_total||0) - Number(row.return_total||0) - Number(row.payments_total||0);
        const current = this.db.prepare(
          'SELECT balance, total_purchases, visits_count FROM customers WHERE id=? AND _deleted=0'
        ).get(id);
        const nextTotalPurchases = Math.max(
          Number(row.sales_total || 0) - Number(row.return_total || 0), 0
        );
        const nextVisits = Number(row.visits || 0);
        if (
          !current ||
          Number(current.balance || 0) !== balance ||
          Number(current.total_purchases || 0) !== nextTotalPurchases ||
          Number(current.visits_count || 0) !== nextVisits
        ) {
          this.db.prepare(`UPDATE customers
            SET balance=?, total_purchases=?, visits_count=?, updated_at=?,
                _sync_status='pending', _dirty=1, _local_updated_at=?
            WHERE id=?`).run(
            balance, nextTotalPurchases, nextVisits, now, now, id
          );
        }
      }
    } catch (e) { this.lastError = `reconcile customers: ${e?.message || e}`; }
    try {
      const suppliers = this.db.prepare(`SELECT id, opening_balance FROM suppliers WHERE _deleted=0`).all();
      for (const supplier of suppliers) {
        const row = this.db.prepare(`SELECT
          COALESCE((SELECT SUM(total) FROM purchases WHERE supplier_id=? AND status='completed' AND _deleted=0),0) purchases_total,
          COALESCE((SELECT SUM(r.total) FROM purchase_returns r JOIN purchases p ON p.id=r.original_purchase_id
            WHERE r.supplier_id=? AND r.status='completed' AND r._deleted=0 AND p.status='completed' AND p._deleted=0),0) return_total,
          COALESCE((SELECT SUM(paid_amount) FROM purchases WHERE supplier_id=? AND status='completed' AND _deleted=0),0) paid_at_purchase,
          COALESCE((SELECT SUM(amount) FROM supplier_payments WHERE supplier_id=? AND _deleted=0),0) payments_total`).get(supplier.id,supplier.id,supplier.id,supplier.id);
        const balance = Number(supplier.opening_balance||0) + Number(row.purchases_total||0) - Number(row.return_total||0) - Number(row.paid_at_purchase||0) - Number(row.payments_total||0);
        const current = this.db.prepare(
          'SELECT balance FROM suppliers WHERE id=? AND _deleted=0'
        ).get(supplier.id);
        if (!current || Number(current.balance || 0) !== balance) {
          this.db.prepare(`UPDATE suppliers
            SET balance=?, updated_at=?, _sync_status='pending', _dirty=1, _local_updated_at=?
            WHERE id=?`).run(balance, now, now, supplier.id);
        }
      }
    } catch (e) { this.lastError = `reconcile suppliers: ${e?.message || e}`; }
  }

  async pullAll() {
    for (const table of SYNC_ORDER) {
      await this.pullTable(table);
    }
  }

  async pullTable(table) {
    const cfg = TABLES[table];
    const fullRefresh = FULL_REFRESH_TABLES.has(table);
    const watermarkCol = WATERMARK_COLUMN[table];
    let watermark = null;
    let cursorId = null;

    if (!fullRefresh) {
      const meta = this.db.prepare(
        'SELECT last_pulled_at, last_pulled_id FROM _sync_meta WHERE table_name=?'
      ).get(table);
      watermark = meta?.last_pulled_at || null;
      cursorId = meta?.last_pulled_id || null;
    }

    let iterations = 0;
    let fullRefreshCursorId = null;

    while (iterations++ < 20) {
      let query = this.supabase.from(table).select('*').limit(PULL_BATCH);

      if (fullRefresh) {
        // Full-refresh tables are intentionally small lookup tables, but do
        // not silently stop at the first 500 rows if an installation grows.
        if (fullRefreshCursorId) query = query.gt('id', fullRefreshCursorId);
        query = query.order('id', { ascending: true });
      } else {
        // Use a stable (timestamp, id) cursor. A timestamp-only `gt`
        // watermark can permanently skip rows when several rows share the
        // same updated_at/created_at value and straddle a 500-row page.
        if (watermark) {
          if (cursorId) {
            query = query.or(
              `${watermarkCol}.gt.${watermark},and(${watermarkCol}.eq.${watermark},id.gt.${cursorId})`
            );
          } else {
            // First run after upgrading an older local database.
            query = query.gte(watermarkCol, watermark);
          }
        }
        query = query.order(watermarkCol, { ascending: true })
          .order('id', { ascending: true });
      }

      const { data, error } = await query;
      if (error) {
        throw new Error(`pull ${table}: ${error.message || error}`);
      }
      if (!data?.length) break;

      // Process the page first. The cursor is only committed after every
      // row in the page has been accepted. This prevents a transient local
      // SQLite error from advancing the watermark past an un-applied row.
      let pageLastTimestamp = watermark;
      let pageLastId = cursorId;

      for (const remoteRow of data) {
        if (!remoteRow?.id) continue;

        // During the upgrade fallback (timestamp-only cursor), avoid
        // replaying rows already consumed at the same timestamp.
        if (!fullRefresh && watermark && !cursorId) {
          const seen = remoteRow[watermarkCol];
          if (seen && seen === watermark && pageLastId && String(remoteRow.id) <= String(pageLastId)) {
            continue;
          }
        }

        this.upsertLocalFromRemote(table, cfg, remoteRow);

        if (!fullRefresh) {
          const seen = remoteRow[watermarkCol];
          if (
            seen &&
            (!pageLastTimestamp ||
              seen > pageLastTimestamp ||
              (seen === pageLastTimestamp && String(remoteRow.id) > String(pageLastId || '')))
          ) {
            pageLastTimestamp = seen;
            pageLastId = String(remoteRow.id);
          }
        }
      }

      if (fullRefresh) {
        fullRefreshCursorId = String(data[data.length - 1]?.id || '');
        if (data.length < PULL_BATCH || !fullRefreshCursorId) break;
        continue;
      }

      if (pageLastTimestamp) {
        watermark = pageLastTimestamp;
        cursorId = pageLastId;
        this.db.prepare(`
          INSERT INTO _sync_meta(table_name,last_pulled_at,last_pulled_id)
          VALUES(?,?,?)
          ON CONFLICT(table_name) DO UPDATE SET
            last_pulled_at=excluded.last_pulled_at,
            last_pulled_id=excluded.last_pulled_id
        `).run(table, watermark, cursorId || null);
      }

      if (data.length < PULL_BATCH) break;
    }
  }

  upsertLocalFromRemote(table, cfg, remoteRow) {
    if (!remoteRow?.id) return;
    const local = this.db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(remoteRow.id);
    const remoteUpdated = remoteRow.updated_at || remoteRow.created_at || null;
    const localUpdated = local?._local_updated_at || local?.updated_at || null;
    if (!['customers', 'suppliers'].includes(table) && local?._dirty === 1 && remoteUpdated && localUpdated && remoteUpdated > localUpdated) {
      this.db.prepare(`INSERT INTO _sync_conflicts(table_name,record_id,local_updated_at,remote_updated_at,remote_payload,created_at) VALUES(?,?,?,?,?,?)`).run(table, remoteRow.id, localUpdated, remoteUpdated, JSON.stringify(remoteRow), new Date().toISOString());
      this.db.prepare(`UPDATE ${table} SET _sync_status='conflict', _last_error=? WHERE id=?`).run('remote-change-detected', remoteRow.id);
      return;
    }
    if (local?._dirty === 1) return;
    const row = { id: remoteRow.id };
    for (const col of cfg.columns) if (remoteRow[col] !== undefined) row[col] = typeof remoteRow[col] === 'boolean' ? (remoteRow[col] ? 1 : 0) : remoteRow[col];
    const deleted = !!remoteRow.deleted_at;
    const cols = Object.keys(row);
    const insertCols = [...cols, '_sync_status', '_dirty', '_deleted', '_local_updated_at'];
    const values = [...cols.map((c) => row[c]), 'synced', 0, deleted ? 1 : 0, remoteUpdated || new Date().toISOString()];
    const updateSet = cols.filter((c) => c !== 'id').map((c) => `${c}=excluded.${c}`);
    updateSet.push(`_sync_status='synced'`, `_dirty=0`, `_deleted=${deleted ? 1 : 0}`, `_local_updated_at=excluded._local_updated_at`);
    this.db.prepare(`INSERT INTO ${table}(${insertCols.join(',')}) VALUES(${insertCols.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${updateSet.join(',')}`).run(...values);
  }
}

module.exports = { SyncEngine };
