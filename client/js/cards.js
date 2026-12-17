export const SUIT_SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
const FACE = { J: 'J', Q: 'Q', K: 'K' };

export function cardHTML(c, cls = '') {
  if (!c || c.hidden) return `<div class="card back ${cls}"></div>`;
  const sym = SUIT_SYM[c.s] || '?';
  const face = FACE[c.r];
  const pip = face ? `<div class="pip face">${face}${sym}</div>` : c.r === 'A' ? `<div class="pip" style="font-size:calc(var(--cw)*0.7)">${sym}</div>` : `<div class="pip">${sym}</div>`;
  return `<div class="card s-${c.s} ${cls}"><div class="idx">${c.r}<small>${sym}</small></div>${pip}<div class="idx br">${c.r}<small>${sym}</small></div></div>`;
}

export function fmt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '0';
  return Math.floor(Number(n)).toLocaleString('tr-TR');
}

export function shortFmt(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(n % 1e9 ? 1 : 0).replace('.', ',') + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace('.', ',') + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(n % 1e3 ? 1 : 0).replace('.', ',') + 'K';
  return String(n);
}

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export function chipColor(amount) {
  if (amount >= 25000) return '#0f8a5f';
  if (amount >= 5000) return '#c8102e';
  if (amount >= 1000) return '#d4af37';
  if (amount >= 500) return '#7b2fbf';
  if (amount >= 100) return '#111';
  if (amount >= 50) return '#d2691e';
  return '#4a6fd4';
}
