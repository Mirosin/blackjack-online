// Sunucu bağlantısı (socket.io)
export class Net {
  constructor() {
    this.socket = null;
    this.handlers = new Map();
    this.offset = 0; // sunucu saati - yerel saat
    this.baseUrl = location.origin;
    this.status = 'idle';
    this.onStatus = () => {};
    this.onHello = () => {};
    this.token = null;
    this.nickname = '';
  }

  connect(url, token, nickname, getRestore) {
    this.getRestore = getRestore || (() => null);
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.close();
    }
    this.token = token;
    this.nickname = nickname;
    this.baseUrl = url ? url.replace(/\/+$/, '') : location.origin;
    this.setStatus('connecting');
    // eslint-disable-next-line no-undef
    const s = (this.socket = io(url || undefined, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 800,
      reconnectionDelayMax: 4000,
      timeout: 8000,
    }));
    s.on('connect', async () => {
      this.setStatus('connecting');
      const hello = await this.call('hello', { token: this.token, nickname: this.nickname, restore: this.getRestore() });
      if (hello && hello.ok) {
        this.setStatus('online');
        this.syncClock();
        this.onHello(hello);
      } else {
        this.setStatus('error', hello && hello.error);
      }
    });
    s.on('disconnect', () => this.setStatus('offline'));
    s.on('connect_error', () => this.setStatus('offline'));
    for (const [ev, fns] of this.handlers) for (const fn of fns) s.on(ev, fn);
  }

  setStatus(st, detail) {
    this.status = st;
    this.onStatus(st, detail);
  }

  on(ev, fn) {
    if (!this.handlers.has(ev)) this.handlers.set(ev, []);
    this.handlers.get(ev).push(fn);
    if (this.socket) this.socket.on(ev, fn);
  }

  call(ev, ...args) {
    return new Promise((resolve) => {
      if (!this.socket || !this.socket.connected) return resolve({ ok: false, error: 'Sunucuya bağlı değilsin' });
      let done = false;
      const t = setTimeout(() => {
        if (!done) {
          done = true;
          resolve({ ok: false, error: 'Sunucu yanıt vermedi' });
        }
      }, 15000);
      this.socket.emit(ev, ...args, (res) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(res);
      });
    });
  }

  async syncClock() {
    const samples = [];
    for (let i = 0; i < 4; i++) {
      const t0 = Date.now();
      const st = await this.call('time');
      const t1 = Date.now();
      if (typeof st === 'number') samples.push({ rtt: t1 - t0, off: st - (t0 + t1) / 2 });
    }
    samples.sort((a, b) => a.rtt - b.rtt);
    if (samples.length) this.offset = samples[0].off;
  }

  now() {
    return Date.now() + this.offset;
  }

  abs(url) {
    if (!url) return url;
    if (url.startsWith('/u/')) return this.baseUrl + url;
    return url;
  }
}
