'use strict';
// Blackjack Online sunucusu: lobi, masalar, arkadaşlar, özel mesaj, sohbet, GIF arama, müzik.
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Store, MAX_CHIPS } = require('./store');
const { Room } = require('./room');
const { parseYouTube } = require('./music');

const CLIENT_DIR = path.join(__dirname, '..', 'client');
const MAX_UPLOAD = 4 * 1024 * 1024;
const PROTOCOL_VERSION = 1;

function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf.slice(0, 6).toString('ascii') === 'GIF87a' || buf.slice(0, 6).toString('ascii') === 'GIF89a') return 'gif';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('ascii') === 'PNG') return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

const MIME = { gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

function validImageUrl(u) {
  if (typeof u !== 'string' || u.length > 1500) return false;
  if (/^\/u\/[a-f0-9]{40}\.(gif|png|jpg|webp)$/.test(u)) return true;
  try {
    const url = new URL(u);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function cleanText(t, max) {
  return String(t || '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

async function fetchJson(url, timeoutMs = 7000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'BlackjackOnline/1.0' } });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch {
        out[idx] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function startServer(opts = {}) {
  const host = opts.host || '0.0.0.0';
  const port = opts.port == null ? 3000 : opts.port;
  const dataDir = opts.dataDir === undefined ? path.join(__dirname, '..', 'data') : opts.dataDir;
  const keys = {
    giphy: opts.giphyKey || process.env.GIPHY_API_KEY || '',
    tenor: opts.tenorKey || process.env.TENOR_API_KEY || '',
    youtube: opts.youtubeKey || process.env.YOUTUBE_API_KEY || '',
  };
  const timing = opts.timing;
  const store = new Store(dataDir);
  const uploadDir = dataDir ? path.join(dataDir, 'uploads') : null;
  if (uploadDir) fs.mkdirSync(uploadDir, { recursive: true });
  const memUploads = new Map();

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.get('/health', (req, res) => res.json({ ok: true, name: 'blackjack-online', version: PROTOCOL_VERSION }));
  app.get('/u/:file', (req, res) => {
    const m = /^([a-f0-9]{40})\.(gif|png|jpg|webp)$/.exec(req.params.file);
    if (!m) return res.status(404).end();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.type(MIME[m[2]]);
    if (uploadDir) {
      const f = path.join(uploadDir, req.params.file);
      if (fs.existsSync(f)) return res.sendFile(f);
      return res.status(404).end();
    }
    const b = memUploads.get(req.params.file);
    if (!b) return res.status(404).end();
    res.end(b);
  });
  app.use(express.static(CLIENT_DIR, { index: 'index.html', maxAge: 0 }));

  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: true, credentials: false },
    maxHttpBufferSize: MAX_UPLOAD + 64 * 1024,
    pingInterval: 10000,
    pingTimeout: 15000,
  });

  const rooms = new Map(); // id -> Room
  const online = new Map(); // code -> Set(socket)
  const memberRoom = new Map(); // code -> roomId
  const leaveTimers = new Map(); // code -> timeout (bağlantı koparsa kısa süre bekle)

  // ---------- yardımcılar ----------
  const describe = (code) => {
    const p = store.get(code);
    return p ? { nickname: p.nickname, chips: p.chips } : { nickname: '?', chips: 0 };
  };

  const emitTo = (code, ev, data) => {
    const set = online.get(code);
    if (set) for (const s of set) s.emit(ev, data);
  };

  const profileView = (p) => ({
    code: p.code,
    nickname: p.nickname,
    chips: p.chips,
    friends: p.friends.concat(p.claims || []),
    roomId: memberRoom.get(p.code) || null,
  });

  const sendProfile = (code) => {
    const p = store.get(code);
    if (p) emitTo(code, 'profile', profileView(p));
  };

  let lobbyPending = false;
  const lobbyList = () =>
    [...rooms.values()]
      .filter((r) => !r.solo && !r.destroyed)
      .map((r) => {
        const s = r.summary();
        s.hostName = describe(r.hostId).nickname;
        return s;
      })
      .sort((a, b) => b.players - a.players);
  const broadcastLobby = () => {
    if (lobbyPending) return;
    lobbyPending = true;
    setTimeout(() => {
      lobbyPending = false;
      io.to('lobby').emit('lobby', lobbyList());
    }, 200);
  };

  const roomPending = new Set();
  const broadcastRoom = (room) => {
    if (roomPending.has(room.id)) return;
    roomPending.add(room.id);
    setImmediate(() => {
      roomPending.delete(room.id);
      if (room.destroyed) return;
      io.to('room:' + room.id).emit('room:state', room.state(describe));
    });
  };

  const broadcastMusic = (room) => {
    if (room.destroyed) return;
    io.to('room:' + room.id).emit('music', room.music.state());
  };

  const systemChat = (room, text) => {
    const msg = { id: crypto.randomBytes(6).toString('hex'), kind: 'system', text, t: Date.now() };
    room.addChat(msg);
    io.to('room:' + room.id).emit('room:chat', msg);
  };

  const friendsView = (code) => {
    const p = store.get(code);
    if (!p) return null;
    const mk = (c) => {
      const f = store.get(c);
      if (!f) return null;
      const rid = memberRoom.get(c);
      const room = rid && rooms.get(rid);
      return {
        code: c,
        nickname: f.nickname,
        online: online.has(c),
        room: room && !room.solo ? { id: room.id, name: room.name, locked: room.locked, players: room.members.size } : null,
        solo: !!(room && room.solo),
      };
    };
    return {
      friends: p.friends.map(mk).filter(Boolean),
      incoming: p.incoming.map(mk).filter(Boolean),
      outgoing: p.outgoing.map(mk).filter(Boolean),
      claims: (p.claims || []).slice(),
    };
  };

  const sendFriends = (code) => {
    if (online.has(code)) emitTo(code, 'friends', friendsView(code));
  };

  const notifyFriendsOf = (code) => {
    const p = store.get(code);
    if (!p) return;
    for (const f of new Set([...p.friends, ...p.incoming, ...p.outgoing])) sendFriends(f);
  };

  const roomHooks = {
    adjust: (code, delta) => {
      const ok = store.adjust(code, delta);
      if (ok) sendProfile(code);
      return ok;
    },
    changed: (room) => {
      broadcastRoom(room);
      broadcastLobby();
    },
    notice: (room, text) => systemChat(room, text),
    empty: (room) => {
      rooms.delete(room.id);
      broadcastLobby();
    },
    musicChanged: (room) => broadcastMusic(room),
  };

  const leaveRoom = (code, reason) => {
    const rid = memberRoom.get(code);
    if (!rid) return;
    memberRoom.delete(code);
    const room = rooms.get(rid);
    const set = online.get(code);
    if (set) for (const s of set) s.leave('room:' + rid);
    if (room && !room.destroyed) {
      const nick = describe(code).nickname;
      room.removeMember(code);
      if (!room.destroyed) systemChat(room, `${nick} masadan ${reason || 'ayrıldı'}`);
    }
    emitTo(code, 'room:left', { roomId: rid, reason: reason || null });
    sendProfile(code);
    notifyFriendsOf(code);
    broadcastLobby();
  };

  const joinRoom = (code, room) => {
    if (memberRoom.get(code) && memberRoom.get(code) !== room.id) leaveRoom(code);
    const m = room.addMember(code);
    if (!m) return { ok: false, error: 'Masa dolu' };
    memberRoom.set(code, room.id);
    const set = online.get(code);
    if (set) for (const s of set) s.join('room:' + room.id);
    systemChat(room, `${describe(code).nickname} masaya katıldı`);
    sendProfile(code);
    notifyFriendsOf(code);
    broadcastLobby();
    for (const s of set || []) {
      s.emit('room:state', room.state(describe));
      s.emit('room:chatHistory', room.chat);
      s.emit('music', room.music.state());
    }
    return { ok: true, roomId: room.id };
  };

  const ack = (cb, data) => {
    if (typeof cb === 'function') cb(data);
  };

  // ---------- bağlantılar ----------
  io.on('connection', (socket) => {
    let code = null;
    const bucket = { t: Date.now(), n: 0 };
    const rateOk = (max = 6, perMs = 4000) => {
      const now = Date.now();
      if (now - bucket.t > perMs) {
        bucket.t = now;
        bucket.n = 0;
      }
      bucket.n++;
      return bucket.n <= max;
    };
    const needAuth = (fn) => (...args) => {
      const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
      if (!code) return ack(cb, { ok: false, error: 'Önce giriş yapılmalı' });
      try {
        return fn(...args);
      } catch (e) {
        console.error(e);
        return ack(cb, { ok: false, error: 'Sunucu hatası' });
      }
    };
    const currentRoom = () => {
      const rid = memberRoom.get(code);
      return rid ? rooms.get(rid) || null : null;
    };

    socket.on('time', (cb) => ack(cb, Date.now()));

    socket.on('hello', (data, cb) => {
      const p = store.login(data && data.token, data && data.nickname, data && data.restore);
      if (!p) return ack(cb, { ok: false, error: 'Geçersiz kimlik' });
      code = p.code;
      if (!online.has(code)) online.set(code, new Set());
      online.get(code).add(socket);
      if (leaveTimers.has(code)) {
        clearTimeout(leaveTimers.get(code));
        leaveTimers.delete(code);
      }
      socket.join('lobby');
      ack(cb, {
        ok: true,
        profile: profileView(p),
        serverNow: Date.now(),
        version: PROTOCOL_VERSION,
        features: { gif: !!(keys.giphy || keys.tenor), gifProvider: keys.giphy ? 'giphy' : keys.tenor ? 'tenor' : null, ytSearch: !!keys.youtube },
      });
      socket.emit('lobby', lobbyList());
      sendFriends(code);
      notifyFriendsOf(code);
      sendProfile(code);
      // Bağlantı koptuysa ve masa hâlâ duruyorsa geri dön
      const room = currentRoom();
      if (room && room.members.has(code)) {
        socket.join('room:' + room.id);
        socket.emit('room:state', room.state(describe));
        socket.emit('room:chatHistory', room.chat);
        socket.emit('music', room.music.state());
      } else if (memberRoom.has(code)) {
        memberRoom.delete(code);
      }
    });

    socket.on('nickname', needAuth((name, cb) => {
      const n = store.setNickname(code, name);
      if (!n) return ack(cb, { ok: false, error: 'Takma ad 2-20 karakter olmalı' });
      sendProfile(code);
      notifyFriendsOf(code);
      const room = currentRoom();
      if (room) broadcastRoom(room);
      broadcastLobby();
      ack(cb, { ok: true, nickname: n });
    }));

    socket.on('chips:add', needAuth((amount, cb) => {
      if (memberRoom.has(code)) return ack(cb, { ok: false, error: 'Masadayken çip eklenemez. Önce masadan çık.' });
      const a = Math.floor(Number(amount));
      if (!Number.isFinite(a) || a <= 0 || a > 1e9) return ack(cb, { ok: false, error: 'Geçersiz miktar (1 - 1.000.000.000)' });
      const p = store.get(code);
      if (p.chips + a > MAX_CHIPS) return ack(cb, { ok: false, error: 'Çip üst sınırına ulaştın' });
      store.adjust(code, a);
      sendProfile(code);
      ack(cb, { ok: true, chips: store.get(code).chips });
    }));

    socket.on('lobby:list', needAuth((cb) => ack(cb, lobbyList())));

    socket.on('room:create', needAuth((opts, cb) => {
      opts = opts || {};
      const name = cleanText(opts.name, 32) || `${describe(code).nickname} masası`;
      const pw = opts.password ? String(opts.password).slice(0, 64) : null;
      const id = crypto.randomBytes(5).toString('hex');
      const room = new Room({ id, name, hostId: code, password: pw, rules: opts.rules, solo: !!opts.solo, timing, hooks: roomHooks });
      rooms.set(id, room);
      const r = joinRoom(code, room);
      if (!r.ok) {
        rooms.delete(id);
        return ack(cb, r);
      }
      if (room.solo) room.start(code);
      ack(cb, { ok: true, roomId: id });
    }));

    socket.on('room:join', needAuth((data, cb) => {
      const room = rooms.get(data && data.roomId);
      if (!room || room.destroyed) return ack(cb, { ok: false, error: 'Masa bulunamadı' });
      const c = room.canJoin(code, data.password);
      if (!c.ok) return ack(cb, c);
      ack(cb, joinRoom(code, room));
    }));

    socket.on('room:leave', needAuth((cb) => {
      leaveRoom(code);
      ack(cb, { ok: true });
    }));

    socket.on('room:start', needAuth((cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      const r = room.start(code);
      if (r.ok) systemChat(room, 'Oyun başladı! Bahislerinizi koyun.');
      ack(cb, r);
    }));

    socket.on('room:kick', needAuth((target, cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      if (room.hostId !== code) return ack(cb, { ok: false, error: 'Sadece masa yöneticisi atabilir' });
      if (!room.members.has(target) || target === code) return ack(cb, { ok: false, error: 'Geçersiz oyuncu' });
      leaveRoom(target, 'atıldı');
      ack(cb, { ok: true });
    }));

    const gameCall = (fn) => needAuth((...args) => {
      const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      ack(cb, fn(room, ...args));
    });
    socket.on('game:bet', gameCall((room, amount) => room.placeBet(code, amount)));
    socket.on('game:clearBet', gameCall((room) => room.clearBet(code)));
    socket.on('game:insurance', gameCall((room, take) => room.insurance(code, !!take)));
    socket.on('game:action', gameCall((room, action) => room.action(code, String(action))));

    // ---------- sohbet ----------
    const buildMsg = (data) => {
      if (!data || typeof data !== 'object') return null;
      const kind = data.kind;
      const msg = { id: crypto.randomBytes(6).toString('hex'), from: code, nickname: describe(code).nickname, kind, t: Date.now() };
      if (kind === 'text') {
        msg.text = cleanText(data.text, 400);
        if (!msg.text) return null;
      } else if (kind === 'gif' || kind === 'sticker') {
        if (data.url) {
          if (!validImageUrl(data.url)) return null;
          msg.url = data.url;
        } else if (kind === 'sticker' && data.text) {
          msg.text = cleanText(data.text, 40);
          if (!msg.text) return null;
        } else return null;
      } else return null;
      return msg;
    };

    socket.on('room:chat', needAuth((data, cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      if (!rateOk()) return ack(cb, { ok: false, error: 'Çok hızlı mesaj atıyorsun' });
      const msg = buildMsg(data);
      if (!msg) return ack(cb, { ok: false, error: 'Geçersiz mesaj' });
      room.addChat(msg);
      io.to('room:' + room.id).emit('room:chat', msg);
      ack(cb, { ok: true });
    }));

    // ---------- arkadaşlar ----------
    socket.on('friends:get', needAuth((cb) => ack(cb, friendsView(code))));

    socket.on('friends:request', needAuth((target, cb) => {
      target = String(target || '').trim().toUpperCase().replace(/^#/, '');
      const me = store.get(code);
      const other = store.get(target);
      if (!other) return ack(cb, { ok: false, error: 'Bu koda sahip oyuncu bulunamadı' });
      if (target === code) return ack(cb, { ok: false, error: 'Kendini ekleyemezsin :)' });
      if (me.friends.includes(target)) return ack(cb, { ok: false, error: 'Zaten arkadaşsınız' });
      if (me.incoming.includes(target)) {
        // Karşı taraf zaten istek atmış: direkt arkadaş olun
        me.incoming = me.incoming.filter((c) => c !== target);
        other.outgoing = other.outgoing.filter((c) => c !== code);
        me.friends.push(target);
        other.friends.push(code);
      } else if (!me.outgoing.includes(target)) {
        if (me.outgoing.length > 100) return ack(cb, { ok: false, error: 'Çok fazla bekleyen istek' });
        me.outgoing.push(target);
        other.incoming.push(code);
      }
      store.save();
      sendFriends(code);
      sendFriends(target);
      ack(cb, { ok: true });
    }));

    socket.on('friends:respond', needAuth((data, cb) => {
      const target = data && data.code;
      const me = store.get(code);
      const other = store.get(target);
      if (!other || !me.incoming.includes(target)) return ack(cb, { ok: false, error: 'İstek bulunamadı' });
      me.incoming = me.incoming.filter((c) => c !== target);
      other.outgoing = other.outgoing.filter((c) => c !== code);
      if (data.accept) {
        if (!me.friends.includes(target)) me.friends.push(target);
        if (!other.friends.includes(code)) other.friends.push(code);
      }
      store.save();
      sendFriends(code);
      sendFriends(target);
      ack(cb, { ok: true });
    }));

    socket.on('friends:remove', needAuth((target, cb) => {
      const me = store.get(code);
      const other = store.get(target);
      me.friends = me.friends.filter((c) => c !== target);
      me.outgoing = me.outgoing.filter((c) => c !== target);
      me.claims = (me.claims || []).filter((c) => c !== target);
      if (other) other.claims = (other.claims || []).filter((c) => c !== code);
      if (other) {
        other.friends = other.friends.filter((c) => c !== code);
        other.incoming = other.incoming.filter((c) => c !== code);
      }
      store.save();
      sendFriends(code);
      if (other) sendFriends(target);
      ack(cb, { ok: true });
    }));

    socket.on('dm:send', needAuth((data, cb) => {
      const target = data && data.to;
      const me = store.get(code);
      if (!me.friends.includes(target)) return ack(cb, { ok: false, error: 'Sadece arkadaşlarına mesaj atabilirsin' });
      if (!rateOk()) return ack(cb, { ok: false, error: 'Çok hızlı mesaj atıyorsun' });
      const msg = buildMsg(data);
      if (!msg) return ack(cb, { ok: false, error: 'Geçersiz mesaj' });
      msg.to = target;
      store.addDm(code, target, msg);
      emitTo(target, 'dm', msg);
      emitTo(code, 'dm', msg);
      ack(cb, { ok: true });
    }));

    socket.on('dm:history', needAuth((target, cb) => {
      const me = store.get(code);
      if (!me.friends.includes(target)) return ack(cb, { ok: false, error: 'Arkadaş değilsiniz' });
      ack(cb, { ok: true, messages: store.dmHistory(code, target) });
    }));

    socket.on('invite', needAuth((target, cb) => {
      const me = store.get(code);
      const room = currentRoom();
      if (!room || room.solo) return ack(cb, { ok: false, error: 'Davet için bir masada olmalısın' });
      if (!me.friends.includes(target)) return ack(cb, { ok: false, error: 'Sadece arkadaşlarını davet edebilirsin' });
      room.invited.add(target);
      const msg = {
        id: crypto.randomBytes(6).toString('hex'),
        from: code,
        to: target,
        nickname: me.nickname,
        kind: 'invite',
        roomId: room.id,
        roomName: room.name,
        t: Date.now(),
      };
      store.addDm(code, target, msg);
      emitTo(target, 'dm', msg);
      emitTo(code, 'dm', msg);
      ack(cb, { ok: true });
    }));

    // ---------- yükleme (kendi GIF / sticker) ----------
    socket.on('upload', needAuth((data, cb) => {
      if (!rateOk(10, 10000)) return ack(cb, { ok: false, error: 'Çok hızlı yükleme' });
      const buf = data && Buffer.isBuffer(data.bytes) ? data.bytes : data && data.bytes instanceof ArrayBuffer ? Buffer.from(data.bytes) : null;
      if (!buf || buf.length === 0) return ack(cb, { ok: false, error: 'Dosya okunamadı' });
      if (buf.length > MAX_UPLOAD) return ack(cb, { ok: false, error: 'Dosya en fazla 4 MB olabilir' });
      const ext = sniffImage(buf);
      if (!ext) return ack(cb, { ok: false, error: 'Sadece GIF, PNG, JPG veya WEBP' });
      const name = crypto.createHash('sha1').update(buf).digest('hex') + '.' + ext;
      if (uploadDir) {
        const f = path.join(uploadDir, name);
        if (!fs.existsSync(f)) fs.writeFileSync(f, buf);
      } else {
        memUploads.set(name, buf);
      }
      ack(cb, { ok: true, url: '/u/' + name });
    }));

    // ---------- GIF / sticker arama ----------
    socket.on('gif:search', needAuth(async (data, cb) => {
      if (!rateOk(12, 6000)) return ack(cb, { ok: false, error: 'Biraz yavaş :)' });
      const q = cleanText(data && data.q, 80);
      const type = data && data.type === 'stickers' ? 'stickers' : 'gifs';
      try {
        let items = [];
        if (keys.giphy) {
          const base = `https://api.giphy.com/v1/${type}/`;
          const url = q
            ? `${base}search?api_key=${encodeURIComponent(keys.giphy)}&q=${encodeURIComponent(q)}&limit=30&rating=pg-13&lang=tr`
            : `${base}trending?api_key=${encodeURIComponent(keys.giphy)}&limit=30&rating=pg-13`;
          const j = await fetchJson(url);
          items = (j.data || []).map((g) => ({
            url: g.images && (g.images.fixed_height || g.images.original).url,
            preview: g.images && (g.images.fixed_height_small || g.images.fixed_height || g.images.original).url,
          }));
        } else if (keys.tenor) {
          const base = 'https://tenor.googleapis.com/v2/';
          const extra = type === 'stickers' ? '&searchfilter=sticker' : '';
          const url = q
            ? `${base}search?key=${encodeURIComponent(keys.tenor)}&q=${encodeURIComponent(q)}&limit=30&media_filter=gif,tinygif${extra}&locale=tr_TR`
            : `${base}featured?key=${encodeURIComponent(keys.tenor)}&limit=30&media_filter=gif,tinygif${extra}`;
          const j = await fetchJson(url);
          items = (j.results || []).map((g) => ({
            url: g.media_formats && g.media_formats.gif && g.media_formats.gif.url,
            preview: g.media_formats && (g.media_formats.tinygif || g.media_formats.gif).url,
          }));
        } else {
          return ack(cb, { ok: false, error: 'Sunucuda GIF anahtarı yok. Sunucuyu açan kişi Ayarlar > Bağlantı kısmından GIPHY anahtarı girebilir. Kendi GIF/sticker’larını "Koleksiyonum" sekmesinden ekleyebilirsin.' });
        }
        ack(cb, { ok: true, items: items.filter((i) => i.url && validImageUrl(i.url)) });
      } catch (e) {
        ack(cb, { ok: false, error: 'GIF servisine ulaşılamadı (' + e.message + ')' });
      }
    }));

    // ---------- müzik ----------
    socket.on('music:dj', needAuth((on, cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      const r = on ? room.music.claim(code) : room.music.release(code);
      if (r.ok) {
        broadcastRoom(room);
        systemChat(room, on ? `${describe(code).nickname} artık DJ 🎧` : `${describe(code).nickname} DJ'liği bıraktı`);
      }
      ack(cb, r);
    }));

    const oembed = async (videoId) => {
      try {
        const j = await fetchJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}`, 6000);
        return { videoId, title: j.title, author: j.author_name, ok: true };
      } catch (e) {
        // 401/403: sahibi gömülü oynatmayı kapatmış; 404: yok/gizli
        if (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 400) return { videoId, ok: false, status: e.status };
        return { videoId, title: videoId, ok: true }; // ağ hatası: yine de dene
      }
    };

    socket.on('music:add', needAuth(async (data, cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      if (room.music.dj !== code) return ack(cb, { ok: false, error: 'Önce DJ ol' });
      try {
        if (data && Array.isArray(data.videoIds)) {
          const ids = data.videoIds.filter((v) => typeof v === 'string' && /^[\w-]{11}$/.test(v)).slice(0, 150);
          const infos = await mapLimit(ids, 6, oembed);
          const good = infos.filter((i) => i && i.ok);
          const r = room.music.add(code, good);
          return ack(cb, { ...r, skipped: ids.length - good.length });
        }
        const parsed = parseYouTube(data && data.url);
        if (!parsed) return ack(cb, { ok: false, error: 'Geçerli bir YouTube / YouTube Music linki değil' });
        if (parsed.listId && (data.playlist || !parsed.videoId)) {
          if (keys.youtube) {
            let ids = [];
            let pageToken = '';
            for (let page = 0; page < 3; page++) {
              const j = await fetchJson(`https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(parsed.listId)}&key=${encodeURIComponent(keys.youtube)}${pageToken ? '&pageToken=' + pageToken : ''}`);
              ids = ids.concat((j.items || []).map((i) => i.contentDetails && i.contentDetails.videoId).filter(Boolean));
              if (!j.nextPageToken) break;
              pageToken = j.nextPageToken;
            }
            const infos = await mapLimit(ids, 6, oembed);
            const good = infos.filter((i) => i && i.ok);
            return ack(cb, { ...room.music.add(code, good), skipped: ids.length - good.length });
          }
          // Anahtar yok: DJ'in bilgisayarı listeyi okuyup kimlikleri gönderecek
          return ack(cb, { ok: false, needClientExpand: true, listId: parsed.listId });
        }
        const info = await oembed(parsed.videoId);
        if (!info.ok) return ack(cb, { ok: false, error: 'Bu video oynatılamıyor (gizli, silinmiş ya da sahibi gömülü oynatmaya izin vermiyor)' });
        ack(cb, room.music.add(code, [info]));
      } catch (e) {
        ack(cb, { ok: false, error: 'Eklenemedi: ' + e.message });
      }
    }));

    socket.on('music:search', needAuth(async (q, cb) => {
      if (!keys.youtube) return ack(cb, { ok: false, error: 'Arama için sunucuda YouTube API anahtarı yok. Link yapıştırarak ekleyebilirsin.' });
      try {
        const j = await fetchJson(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=12&q=${encodeURIComponent(cleanText(q, 100))}&key=${encodeURIComponent(keys.youtube)}`);
        ack(cb, {
          ok: true,
          items: (j.items || []).map((i) => ({ videoId: i.id.videoId, title: i.snippet.title, author: i.snippet.channelTitle, thumb: i.snippet.thumbnails && i.snippet.thumbnails.default && i.snippet.thumbnails.default.url })),
        });
      } catch (e) {
        ack(cb, { ok: false, error: 'Arama başarısız: ' + e.message });
      }
    }));

    socket.on('music:control', needAuth((data, cb) => {
      const room = currentRoom();
      if (!room) return ack(cb, { ok: false, error: 'Masada değilsin' });
      ack(cb, room.music.control(code, data && data.op, data && data.arg));
    }));

    socket.on('music:report', needAuth((data) => {
      const room = currentRoom();
      if (room) {
        const before = room.music.current && room.music.current.key;
        room.music.report(code, data);
        const after = room.music.current && room.music.current.key;
        if (data && data.error && before !== after && room.music.lastError) {
          systemChat(room, `"${room.music.lastError.title}" YouTube tarafından gömülü oynatmaya kapalı, geçildi`);
        }
      }
    }));

    socket.on('disconnect', () => {
      if (!code) return;
      const set = online.get(code);
      if (set) {
        set.delete(socket);
        if (set.size === 0) online.delete(code);
      }
      if (!online.has(code)) {
        notifyFriendsOf(code);
        const c = code;
        if (memberRoom.has(c)) {
          // İnternet kısa süre koparsa masadaki yer 20 sn korunur
          leaveTimers.set(
            c,
            setTimeout(() => {
              leaveTimers.delete(c);
              if (!online.has(c)) leaveRoom(c, 'bağlantısı koptu');
            }, opts.reconnectGraceMs == null ? 20000 : opts.reconnectGraceMs)
          );
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        host,
        io,
        store,
        rooms,
        close: () =>
          new Promise((res) => {
            for (const t of leaveTimers.values()) clearTimeout(t);
            for (const r of rooms.values()) r.destroy();
            store.flush();
            io.close();
            server.close(() => res());
            setTimeout(res, 1500);
          }),
      });
    });
  });
}

module.exports = { startServer, parseYouTube, sniffImage };
