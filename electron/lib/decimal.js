// Fixed-point decimal helpers for quantities and money. SQLite stores the
// values as REAL for backward compatibility, but all business arithmetic is
// performed on scaled integers so 9.35 never becomes 9.349999999.
const SCALE = 1000;

function toScaled(value, label = 'value') {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n)) throw new Error(`INVALID_${label.toUpperCase()}`);
  const scaled = Math.round((n + Number.EPSILON) * SCALE);
  if (!Number.isSafeInteger(scaled)) throw new Error(`INVALID_${label.toUpperCase()}`);
  return scaled;
}

function fromScaled(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error('INVALID_SCALED');
  return n / SCALE;
}
function add(...values) { return values.reduce((sum, value) => sum + toScaled(value), 0); }
function subtract(a, b) { return toScaled(a) - toScaled(b); }
function multiply(a, b) { return Math.round((toScaled(a) * toScaled(b)) / SCALE); }
function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error('INVALID_MONEY');
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function quantity(value) { const scaled = toScaled(value, 'quantity'); if (scaled < 0) throw new Error('NEGATIVE_QUANTITY'); return fromScaled(scaled); }

module.exports = { SCALE, toScaled, fromScaled, add, subtract, multiply, money, quantity };
