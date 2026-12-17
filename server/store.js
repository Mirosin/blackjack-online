'use strict';
// Profil (takma ad, çip, arkadaşlar) ve özel mesaj kaydı. Hesap yok:
// her oyuncunun bilgisayarında gizli bir anahtar (token) durur, sunucu sadece hash'ini saklar.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const START_CHIPS = 5000;
const MAX_CHIPS = 1e12;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function hashToken(t) {
  return crypto.createHash('sha256').update(String(t)).digest('hex');
}

function cleanNickname(n) {
  const s = String(n || '')
    .split('').filter((ch) => { const c = ch.charCodeAt(0); return !(c < 32 || (c >= 127 && c <= 159) || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e)); }).join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20);
  return s.length >= 2 ? s : null;
}

class Store {
  constructor(dir) {
    this.dir = dir || null;
    this.profiles = new Map(); // code -> profile
    this.tokens = new Map(); // tokenHash -> code
    this.dms = new Map(); // "A|B" -> [msg]
    this.saveTimer = null;
    this._load();
  }

  _file(name) {
    return path.join(this.dir, name);
  }

  _load() {
    if (!this.dir) return;
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      const data = JSON.parse(fs.readFileSync(this._file('profiles.json'), 'utf8'));
      for (const p of data.profiles || []) {
        this.profiles.set(p.code, p);
        this.tokens.set(p.tokenHash, p.code);
      }
      for (const [k, v] of Object.entries(data.dms || {})) this.dms.set(k, v);
    } catch {
      /* ilk çalıştırma */
    }
  }

  save() {
    if (!this.dir || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 1000);
  }

  flush() {
    if (!this.dir) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const data = { profiles: [...this.profiles.values()], dms: Object.fromEntries(this.dms) };
    const tmp = this._file('profiles.json.tmp');
    try {
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this._file('profiles.json'));
    } catch (e) {
      console.error('Kayıt hatası:', e.message);
    }
  }

  _newCode() {
    let c;
    do {
      c = '';
      for (let i = 0; i < 6; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    } while (this.profiles.has(c));
    return c;
  }

  // Arkadaş kodu gizli anahtardan türetilir: sunucu sıfırlansa bile herkesin kodu aynı kalır
  _codeFromToken(token) {
    const h = crypto.createHash('sha256').update('bj-code:' + token).digest();
    let c = '';
    for (let i = 0; i < 6; i++) c += CODE_ALPHABET[h[i] % CODE_ALPHABET.length];
    return c;
  }

  /**
   * restore: { chips, friends: [kod] } — oyuncunun bilgisayarında saklanan son durum.
   * Sunucu yeniden başlayıp kayıtları kaybettiyse profil bununla geri kurulur.
   * (Çipler zaten ücretsiz olduğu için istemciye güvenmek sorun değil.)
   */
  login(token, nickname, restore) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
    const th = hashToken(token);
    let code = this.tokens.get(th);
    let p = code && this.profiles.get(code);
    if (!p) {
      code = this._codeFromToken(token);
      if (this.profiles.has(code)) code = this._newCode();
      let chips = START_CHIPS;
      if (restore && Number.isFinite(Number(restore.chips)) && Number(restore.chips) >= 0) {
        chips = Math.min(MAX_CHIPS, Math.floor(Number(restore.chips)));
      }
      p = {
        code,
        tokenHash: th,
        nickname: cleanNickname(nickname) || `Oyuncu${code.slice(0, 3)}`,
        chips,
        friends: [],
        incoming: [],
        outgoing: [],
        claims: [],
        createdAt: Date.now(),
      };
      this.profiles.set(code, p);
      this.tokens.set(th, code);
      this.save();
    } else if (nickname) {
      const n = cleanNickname(nickname);
      if (n && n !== p.nickname) {
        p.nickname = n;
        this.save();
      }
    }
    if (!Array.isArray(p.claims)) p.claims = [];
    if (restore && Array.isArray(restore.friends)) {
      for (const c of restore.friends.slice(0, 300)) {
        if (typeof c === 'string' && /^[A-Z0-9]{6}$/.test(c) && c !== p.code && !p.friends.includes(c) && !p.claims.includes(c)) {
          p.claims.push(c);
        }
      }
    }
    this.relinkFriends(p);
    return p;
  }

  // İki taraf da birbirini arkadaş olarak hatırlıyorsa arkadaşlığı geri kur
  relinkFriends(p) {
    const changed = [];
    for (const c of [...p.claims]) {
      const o = this.get(c);
      if (!o) continue;
      const oClaims = Array.isArray(o.claims) ? o.claims : [];
      if (oClaims.includes(p.code) || o.friends.includes(p.code)) {
        if (!p.friends.includes(c)) p.friends.push(c);
        if (!o.friends.includes(p.code)) o.friends.push(p.code);
        p.claims = p.claims.filter((x) => x !== c);
        o.claims = oClaims.filter((x) => x !== p.code);
        changed.push(c);
      }
    }
    if (changed.length) this.save();
    return changed;
  }

  get(code) {
    return this.profiles.get(code) || null;
  }

  setNickname(code, nickname) {
    const p = this.get(code);
    const n = cleanNickname(nickname);
    if (!p || !n) return null;
    p.nickname = n;
    this.save();
    return n;
  }

  // delta negatifse ve yetersizse false döner
  adjust(code, delta) {
    const p = this.get(code);
    if (!p) return false;
    delta = Math.trunc(delta);
    if (p.chips + delta < 0) return false;
    p.chips = Math.min(MAX_CHIPS, p.chips + delta);
    this.save();
    return true;
  }

  dmKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  addDm(a, b, msg) {
    const k = this.dmKey(a, b);
    const list = this.dms.get(k) || [];
    list.push(msg);
    while (list.length > 150) list.shift();
    this.dms.set(k, list);
    this.save();
  }

  dmHistory(a, b) {
    return this.dms.get(this.dmKey(a, b)) || [];
  }
}

module.exports = { Store, cleanNickname, START_CHIPS, MAX_CHIPS };
