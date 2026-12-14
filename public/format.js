// public/format.js — Display formatting helpers (DOM-free, moved from queries.js).

export function prettyHeader(col) {
  return String(col)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const n = toNumber(value);
  if (n === null) return String(value);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

// Numeric formatter for charts/tables: number-or-null (never a string).
export function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
