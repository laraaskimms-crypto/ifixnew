const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const PASSWORD_VERSION = 'scrypt-v1';
const INTERNAL_DOMAIN = 'internal.pos';

function nowIso() {
  return new Date().toISOString();
}

function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function roleInvoicePrefix(role) {
  return ({ admin: 'A', manager: 'M', cashier: 'C', technician: 'F' })[role] || 'C';
}

function nextInvoiceCode(db, role) {
  const letter = roleInvoicePrefix(role);
  const rows = db.prepare('SELECT invoice_prefix FROM profiles WHERE invoice_prefix LIKE ? AND _deleted=0').all(`${letter}%`);
  let max = 0;
  for (const row of rows) {
    const match = new RegExp(`^${letter}(\\d+)$`, 'i').exec(String(row.invoice_prefix || ''));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${letter}${String(max + 1).padStart(2, '0')}`;
}

function normalizeAllowedRoutes(value) {
  if (value == null || value === '') return null;
  if (Array.isArray(value)) return JSON.stringify([...new Set(value.map(String))]);
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? JSON.stringify([...new Set(parsed.map(String))]) : null;
  } catch { return null; }
}

function internalEmail(userId) {
  return `${userId}@${INTERNAL_DOMAIN}`;
}

function deviceKeyPath() {
  return path.join(app.getPath('userData'), 'local-auth-device.key');
}

function getDeviceKey() {
  const filename = deviceKeyPath();
  try {
    const raw = fs.readFileSync(filename);
    if (raw.length === 32) return raw;
  } catch { /* first launch */ }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(filename, key);
  return key;
}

function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6) {
    throw new Error('password-too-short');
  }
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024
  });
  return `${PASSWORD_VERSION}$32768$8$1$${salt.toString('base64')}$${derived.toString('base64')}`;
}

function verifyPassword(password, encoded) {
  try {
    const [version, n, r, p, saltB64, hashB64] = String(encoded || '').split('$');
    if (version !== PASSWORD_VERSION || !saltB64 || !hashB64) return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024
    });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function encryptPassword(password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getDeviceKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return `v1$${iv.toString('base64')}$${cipher.getAuthTag().toString('base64')}$${ciphertext.toString('base64')}`;
}

function decryptPassword(encoded) {
  if (!encoded) return null;
  const [version, ivB64, tagB64, ciphertextB64] = String(encoded).split('$');
  if (version !== 'v1') return null;
  const decipher = crypto.createDecipheriv('aes-256-gcm', getDeviceKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextB64, 'base64')), decipher.final()]).toString('utf8');
}

function publicProfile(row) {
  if (!row) return null;
  const out = { ...row };
  delete out.password_hash;
  delete out.is_client_trial;
  delete out.expires_at;
  delete out._sync_status;
  delete out._dirty;
  delete out._deleted;
  delete out._retry_count;
  delete out._last_error;
  delete out._local_updated_at;
  return out;
}

function getProfile(db, userId) {
  return db.prepare('SELECT * FROM profiles WHERE id = ? AND _deleted = 0').get(userId) || null;
}

function requireAdmin(db, actorId) {
  const actor = getProfile(db, actorId);
  if (!actor || actor._deleted === 1 || !actor.is_active || actor.role !== 'admin') {
    throw new Error('permission-denied');
  }
  return actor;
}

function validateUserPayload(payload) {
  const username = normalizeUsername(payload.username);
  const fullName = String(payload.fullName || '').trim();
  const role = ['admin', 'manager', 'cashier', 'technician'].includes(payload.role) ? payload.role : 'cashier';
  if (!username || !fullName) throw new Error('missing-user-fields');
  if (!/^[a-z0-9._-]{3,64}$/i.test(username)) throw new Error('invalid-username');
  if (role !== 'admin' && !payload.branchId) throw new Error('branch-required');
  return { username, fullName, role };
}

function queueUser(db, row, operation, passwordCiphertext, ts) {
  const existing = db.prepare('SELECT created_at, password_ciphertext FROM _user_outbox WHERE user_id = ?').get(row.id);
  db.prepare(`
    INSERT INTO _user_outbox (
      user_id, operation, auth_email, password_ciphertext, full_name, username, role,
      branch_id, is_active, is_owner_admin, allowed_routes, invoice_prefix,
      created_at, updated_at, attempt_count, last_error
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(user_id) DO UPDATE SET
      operation = excluded.operation,
      auth_email = excluded.auth_email,
      password_ciphertext = COALESCE(excluded.password_ciphertext, _user_outbox.password_ciphertext),
      full_name = excluded.full_name,
      username = excluded.username,
      role = excluded.role,
      branch_id = excluded.branch_id,
      is_active = excluded.is_active,
      is_owner_admin = excluded.is_owner_admin,
      allowed_routes = excluded.allowed_routes,
      invoice_prefix = excluded.invoice_prefix,
      updated_at = excluded.updated_at,
      attempt_count = 0,
      last_error = NULL
  `).run(
    row.id, operation, row.auth_email || internalEmail(row.id), passwordCiphertext || null,
    row.full_name || '', row.username || '', row.role || 'cashier', row.branch_id || null,
    row.is_active ? 1 : 0, row.is_owner_admin ? 1 : 0, row.allowed_routes || null, row.invoice_prefix || roleInvoicePrefix(row.role),
    existing?.created_at || ts, ts
  );
}

function localLogin(db, { username, password }) {
  const normalized = normalizeUsername(username);
  const row = db.prepare(`
    SELECT * FROM profiles
    WHERE lower(username) = ? AND _deleted = 0 AND is_active = 1
  `).get(normalized);
  if (!row || !verifyPassword(password, row.password_hash)) throw new Error('invalid-credentials');
  const ts = nowIso();
  db.prepare('UPDATE profiles SET last_login_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, row.id);
  return publicProfile({ ...row, last_login_at: ts, updated_at: ts });
}

function cacheRemoteCredentials(db, payload) {
  const ts = nowIso();
  const userId = payload.userId;
  if (!userId || !payload.password) throw new Error('invalid-auth-cache');
  const hash = hashPassword(payload.password);
  const existing = getProfile(db, userId);
  const metadata = payload.profile || {};
  const canRefreshFromCloud = !existing || (!existing._dirty && existing._sync_status === 'synced');
  const row = {
    id: userId,
    full_name: canRefreshFromCloud ? (metadata.full_name || existing?.full_name || '') : (existing?.full_name || metadata.full_name || ''),
    username: normalizeUsername(existing?.username || payload.username),
    auth_email: payload.authEmail || existing?.auth_email || internalEmail(userId),
    role: canRefreshFromCloud ? (metadata.role || existing?.role || 'cashier') : (existing?.role || metadata.role || 'cashier'),
    is_active: (canRefreshFromCloud ? (metadata.is_active ?? 1) : (existing?.is_active ?? 1)) ? 1 : 0,
    branch_id: canRefreshFromCloud ? (metadata.branch_id ?? existing?.branch_id ?? null) : (existing?.branch_id || metadata.branch_id || null),
    is_owner_admin: (canRefreshFromCloud ? (metadata.is_owner_admin ?? 0) : (existing?.is_owner_admin ?? 0)) ? 1 : 0,
    allowed_routes: canRefreshFromCloud ? normalizeAllowedRoutes(metadata.allowed_routes ?? null) : (existing?.allowed_routes ?? normalizeAllowedRoutes(metadata.allowed_routes ?? null)),
    invoice_prefix: canRefreshFromCloud ? (metadata.invoice_prefix || roleInvoicePrefix(metadata.role || existing?.role || 'cashier')) : (existing?.invoice_prefix || metadata.invoice_prefix || roleInvoicePrefix(existing?.role || metadata.role || 'cashier')),
    created_at: existing?.created_at || ts,
    updated_at: ts,
    password_hash: hash,
    _sync_status: existing?._sync_status || 'synced',
    _dirty: existing?._dirty || 0,
    _deleted: 0,
    _local_updated_at: ts
  };
  if (metadata.branches) row.branches = metadata.branches;
  const cols = ['id', 'full_name', 'username', 'auth_email', 'password_hash', 'role', 'is_active', 'branch_id', 'is_owner_admin', 'allowed_routes', 'invoice_prefix', 'created_at', 'updated_at', '_sync_status', '_dirty', '_deleted', '_local_updated_at'];
  const values = cols.map((c) => row[c] ?? null);
  db.prepare(`INSERT INTO profiles (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})
    ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name, username=excluded.username,
    auth_email=excluded.auth_email, password_hash=excluded.password_hash, updated_at=excluded.updated_at,
    role=CASE WHEN profiles._dirty=1 THEN profiles.role ELSE excluded.role END,
    branch_id=CASE WHEN profiles._dirty=1 THEN profiles.branch_id ELSE excluded.branch_id END,
    is_active=CASE WHEN profiles._dirty=1 THEN profiles.is_active ELSE excluded.is_active END,
    is_owner_admin=CASE WHEN profiles._dirty=1 THEN profiles.is_owner_admin ELSE excluded.is_owner_admin END,
    allowed_routes=CASE WHEN profiles._dirty=1 THEN profiles.allowed_routes ELSE excluded.allowed_routes END,
    invoice_prefix=CASE WHEN profiles._dirty=1 THEN profiles.invoice_prefix ELSE excluded.invoice_prefix END,
    _deleted=0`).run(...values);
  return publicProfile(row);
}

function createLocalUser(db, actorId, payload) {
  requireAdmin(db, actorId);
  const clean = validateUserPayload(payload);
  const passwordHash = hashPassword(payload.password);
  const ts = nowIso();
  const id = payload.id || crypto.randomUUID();
  const duplicate = db.prepare('SELECT id FROM profiles WHERE lower(username) = ? AND _deleted = 0').get(clean.username);
  if (duplicate) throw new Error('duplicate-username');
  const row = {
    id, full_name: clean.fullName, username: clean.username, auth_email: internalEmail(id),
    password_hash: passwordHash, role: clean.role, is_active: payload.isActive === false ? 0 : 1,
    branch_id: clean.role === 'admin' ? null : payload.branchId,
    is_owner_admin: 0, allowed_routes: normalizeAllowedRoutes(payload.allowedRoutes), invoice_prefix: payload.invoicePrefix || nextInvoiceCode(db, clean.role), created_at: ts, updated_at: ts,
    _sync_status: 'pending', _dirty: 1, _deleted: 0, _local_updated_at: ts
  };
  const tx = db.transaction(() => {
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO profiles (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
    queueUser(db, row, 'upsert', encryptPassword(payload.password), ts);
  });
  tx();
  return publicProfile(row);
}

function updateLocalUser(db, actorId, userId, payload) {
  requireAdmin(db, actorId);
  if (actorId === userId) throw new Error('cannot-edit-current-user');
  const existing = getProfile(db, userId);
  if (!existing) throw new Error('user-not-found');
  const clean = validateUserPayload({ ...existing, ...payload, username: payload.username ?? existing.username, fullName: payload.fullName ?? existing.full_name, role: payload.role ?? existing.role, branchId: payload.branchId ?? existing.branch_id });
  if (clean.username !== normalizeUsername(existing.username)) {
    const duplicate = db.prepare('SELECT id FROM profiles WHERE lower(username) = ? AND id <> ? AND _deleted = 0').get(clean.username, userId);
    if (duplicate) throw new Error('duplicate-username');
  }
  const ts = nowIso();
  const next = {
    ...existing, full_name: clean.fullName, username: clean.username, role: clean.role,
    branch_id: clean.role === 'admin' ? null : (payload.branchId ?? existing.branch_id),
    allowed_routes: payload.allowedRoutes !== undefined ? normalizeAllowedRoutes(payload.allowedRoutes) : existing.allowed_routes,
    invoice_prefix: clean.role !== existing.role ? nextInvoiceCode(db, clean.role) : (existing.invoice_prefix || nextInvoiceCode(db, clean.role)),
    is_active: payload.isActive === undefined ? existing.is_active : (payload.isActive ? 1 : 0),
    updated_at: ts, _sync_status: 'pending', _dirty: 1, _deleted: 0, _local_updated_at: ts
  };
  const passwordCiphertext = payload.password ? encryptPassword(payload.password) : null;
  if (payload.password) next.password_hash = hashPassword(payload.password);
  const tx = db.transaction(() => {
    db.prepare(`UPDATE profiles SET full_name=?, username=?, role=?, branch_id=?, allowed_routes=?, invoice_prefix=?, is_active=?, updated_at=?, _sync_status='pending', _dirty=1, _deleted=0, _local_updated_at=?${payload.password ? ', password_hash=?' : ''} WHERE id=?`)
      .run(...(payload.password
        ? [next.full_name, next.username, next.role, next.branch_id, next.allowed_routes, next.invoice_prefix, next.is_active, ts, ts, next.password_hash, userId]
        : [next.full_name, next.username, next.role, next.branch_id, next.allowed_routes, next.invoice_prefix, next.is_active, ts, ts, userId]));
    queueUser(db, next, 'upsert', passwordCiphertext, ts);
  });
  tx();
  return publicProfile(next);
}

function deleteLocalUser(db, actorId, userId) {
  requireAdmin(db, actorId);
  if (actorId === userId) throw new Error('cannot-delete-current-user');
  const row = getProfile(db, userId);
  if (!row) throw new Error('user-not-found');
  const ts = nowIso();
  db.transaction(() => {
    db.prepare(`UPDATE profiles SET _deleted=1, _dirty=1, _sync_status='pending', deleted_at=?, updated_at=?, _local_updated_at=? WHERE id=?`).run(ts, ts, ts, userId);
    queueUser(db, { ...row, is_active: 0, deleted_at: ts, updated_at: ts }, 'delete', null, ts);
  })();
  return true;
}

function getLocalProfile(db, userId) {
  const profile = getProfile(db, userId);
  if (!profile) return null;
  const out = publicProfile(profile);
  if (profile.branch_id) {
    const branch = db.prepare('SELECT id, name FROM branches WHERE id = ? AND _deleted = 0').get(profile.branch_id);
    if (branch) out.branches = branch;
  }
  return out;
}

function getUserOutboxRows(db) {
  return db.prepare('SELECT * FROM _user_outbox ORDER BY updated_at ASC').all();
}

module.exports = {
  INTERNAL_DOMAIN,
  internalEmail,
  localLogin,
  cacheRemoteCredentials,
  createLocalUser,
  updateLocalUser,
  deleteLocalUser,
  getLocalProfile,
  getUserOutboxRows,
  decryptPassword,
  publicProfile
};
