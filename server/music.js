'use strict';
// Masa müziği: bir kişi DJ olur, YouTube / YouTube Music linkleri ekler.
// Sunucu "hangi şarkı, hangi saniyede" bilgisini tutar; herkes kendi bilgisayarında
// aynı noktadan çalar ve sesini kendisi ayarlar.
const crypto = require('crypto');

const MAX_QUEUE = 300;

class Music {
  constructor(onChange) {
    this.onChange = onChange || (() => {});
    this.dj = null;
    this.queue = [];
    this.current = null;
    this.timer = null;
    this.destroyed = false;
  }

  _emit() {
    if (!this.destroyed) this.onChange();
  }

  position() {
    const c = this.current;
    if (!c) return 0;
    if (c.pausedPos != null) return c.pausedPos;
    return Math.max(0, (Date.now() - c.startedAt) / 1000);
  }

  _schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const c = this.current;
    if (!c || c.pausedPos != null || !c.duration) return;
    const ms = c.startedAt + c.duration * 1000 + 1500 - Date.now();
    this.timer = setTimeout(() => this.next(), Math.max(0, ms));
  }

  claim(pid) {
    if (this.dj && this.dj !== pid) return { ok: false, error: 'Şu an başka biri DJ' };
    this.dj = pid;
    this._emit();
    return { ok: true };
  }

  release(pid) {
    if (this.dj !== pid) return { ok: false, error: 'DJ sen değilsin' };
    this.dj = null;
    this._emit();
    return { ok: true };
  }

  memberLeft(pid) {
    if (this.dj === pid) {
      this.dj = null;
      this._emit();
    }
  }

  add(pid, items) {
    if (this.dj !== pid) return { ok: false, error: 'Önce DJ ol' };
    let added = 0;
    for (const it of items) {
      if (this.queue.length >= MAX_QUEUE) break;
      if (!it || typeof it.videoId !== 'string' || !/^[\w-]{11}$/.test(it.videoId)) continue;
      this.queue.push({
        videoId: it.videoId,
        title: String(it.title || it.videoId).slice(0, 140),
        author: String(it.author || '').slice(0, 80),
      });
      added++;
    }
    if (!this.current && this.queue.length) this.next(false);
    this._emit();
    return { ok: true, added };
  }

  next(emit = true) {
    const item = this.queue.shift();
    this.current = item
      ? { ...item, key: crypto.randomBytes(6).toString('hex'), startedAt: Date.now() + 800, pausedPos: null, duration: null }
      : null;
    this._schedule();
    if (emit) this._emit();
  }

  control(pid, op, arg) {
    if (this.dj !== pid) return { ok: false, error: 'Sadece DJ kontrol edebilir' };
    const c = this.current;
    switch (op) {
      case 'pause':
        if (c && c.pausedPos == null) c.pausedPos = this.position();
        break;
      case 'play':
        if (c && c.pausedPos != null) {
          c.startedAt = Date.now() - c.pausedPos * 1000;
          c.pausedPos = null;
        }
        break;
      case 'skip':
        this.next(false);
        break;
      case 'seek': {
        const s = Math.max(0, Number(arg) || 0);
        if (c) {
          if (c.pausedPos != null) c.pausedPos = s;
          else c.startedAt = Date.now() - s * 1000;
        }
        break;
      }
      case 'remove': {
        const i = Math.floor(Number(arg));
        if (i >= 0 && i < this.queue.length) this.queue.splice(i, 1);
        break;
      }
      case 'clear':
        this.queue = [];
        break;
      case 'stop':
        this.queue = [];
        this.current = null;
        break;
      default:
        return { ok: false, error: 'Bilinmeyen komut' };
    }
    this._schedule();
    this._emit();
    return { ok: true };
  }

  // İstemcilerden gelen bilgi: şarkı süresi, bitti, oynatılamadı
  report(pid, data) {
    const c = this.current;
    if (!c || !data || data.key !== c.key) return;
    if (data.duration && !c.duration) {
      const d = Number(data.duration);
      if (Number.isFinite(d) && d > 0 && d < 6 * 3600) {
        c.duration = d;
        this._schedule();
        this._emit();
      }
    } else if (data.ended) {
      const pos = this.position();
      if ((c.duration && pos >= c.duration - 3) || (!c.duration && pos > 10)) {
        this.next();
      }
    } else if (data.error) {
      // 101/150: sahibi gömülü oynatmaya izin vermiyor; 100: video yok; 2/5: geçersiz
      if ([2, 5, 100, 101, 150, 153].includes(Number(data.error))) {
        this.lastError = { title: c.title, code: Number(data.error) };
        this.next();
      }
    }
  }

  state() {
    const c = this.current;
    return {
      dj: this.dj,
      serverNow: Date.now(),
      current: c
        ? {
            key: c.key,
            videoId: c.videoId,
            title: c.title,
            author: c.author,
            startedAt: c.startedAt,
            pausedPos: c.pausedPos,
            duration: c.duration,
          }
        : null,
      queue: this.queue.slice(0, 60).map((q) => ({ videoId: q.videoId, title: q.title, author: q.author })),
      queueLength: this.queue.length,
      lastError: this.lastError || null,
    };
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.destroyed = true;
  }
}

// YouTube / YouTube Music linkinden video veya liste kimliği çıkarır
function parseYouTube(input) {
  const s = String(input || '').trim();
  if (/^[\w-]{11}$/.test(s)) return { videoId: s };
  let url;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\.|^m\./, '');
  const out = {};
  if (host === 'youtu.be') {
    const id = url.pathname.slice(1, 12);
    if (/^[\w-]{11}$/.test(id)) out.videoId = id;
  } else if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    const v = url.searchParams.get('v');
    if (v && /^[\w-]{11}$/.test(v)) out.videoId = v;
    const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
    if (m) out.videoId = m[1];
    const list = url.searchParams.get('list');
    if (list && /^[\w-]{10,64}$/.test(list)) out.listId = list;
  } else {
    return null;
  }
  return out.videoId || out.listId ? out : null;
}

module.exports = { Music, parseYouTube };
