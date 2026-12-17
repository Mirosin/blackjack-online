import { loadSettings, saveSettings, desktop } from './storage.js';
import { Net } from './net.js';
import { cardHTML, fmt, shortFmt, esc, chipColor } from './cards.js';
import { Picker } from './picker.js';
import { MusicPlayer } from './music.js';
import { sfx, setSfxVolume } from './sfx.js';
import { ONLINE_SERVER } from './config.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const stage = $('#stage');

const RESULT_TEXT = { win: 'KAZANDI', blackjack: 'BLACKJACK', lose: 'KAYBETTİ', bust: 'BATTI', push: 'BERABERE', surrender: 'TESLİM' };
const PHASE_TEXT = { lobby: 'Bekleniyor', betting: 'Bahisler', insurance: 'Sigorta', playing: 'Oyunda', dealer: 'Kurpiyer', results: 'Sonuçlar' };
const RESOLUTIONS = [
  [1280, 720], [1366, 768], [1440, 900], [1600, 900], [1680, 1050], [1920, 1080], [2560, 1440], [3440, 1440], [3840, 2160],
];

class App {
  constructor() {
    this.net = new Net();
    this.me = { code: '', nickname: '', chips: 0, roomId: null };
    this.features = {};
    this.lobby = [];
    this.room = null;
    this.friends = { friends: [], incoming: [], outgoing: [] };
    this.dms = new Map();
    this.unread = new Map();
    this.openDm = null;
    this.betPending = 0;
    this.seenCards = new Set();
    this.scale = 1;
    this.off = { x: 0, y: 0 };
    this.screen = null;
    this.lastResultHand = -1;
    this.lastTurnKey = null;
  }

  async init() {
    this.settings = await loadSettings();
    this.applyTheme();
    setSfxVolume(this.settings.audio.sfx);
    this.fitStage();
    window.addEventListener('resize', () => this.fitStage());
    this.picker = new Picker(this);
    this.music = new MusicPlayer(this);
    this.bindGlobal();
    this.bindNet();
    this.menuDecor();
    setInterval(() => this.tickTimers(), 200);
    if (desktop && desktop.onUpdateChanged) {
      desktop.onUpdateChanged((st) => {
        const was = this.updateState && this.updateState.status;
        this.updateState = st;
        if (this.renderUpdate) this.renderUpdate(st);
        if (st.status === 'available' && was !== 'available') this.toast(`🆕 Yeni sürüm var (v${st.latest}). Ayarlar → Güncelleme'den kurabilirsin.`);
      });
    }
    if (desktop) {
      desktop.onDisplayChanged((d) => {
        this.settings.display = { ...this.settings.display, ...d };
        this.saveSettings();
        this.fitStage();
        const ref = $('#set-display-state');
        if (ref) ref.textContent = this.displayStateText(d);
      });
    }
    if (!this.settings.nickname) {
      this.show('nick');
      setTimeout(() => $('#nick-input').focus(), 50);
    } else {
      this.show('menu');
      this.connect();
    }
  }

  // ------------------------------------------------------------ yardımcılar
  fitStage() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const s = Math.min(w / 1920, h / 1080);
    this.scale = s;
    this.off = { x: (w - 1920 * s) / 2, y: (h - 1080 * s) / 2 };
    stage.style.transform = `translate(${this.off.x}px, ${this.off.y}px) scale(${s})`;
  }

  stageRect(el) {
    const r = el.getBoundingClientRect();
    const f = (x, o) => (x - o) / this.scale;
    return { left: f(r.left, this.off.x), top: f(r.top, this.off.y), right: f(r.right, this.off.x), bottom: f(r.bottom, this.off.y) };
  }

  saveSettings() {
    return saveSettings(this.settings);
  }

  toast(text, type = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = text;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), type === 'error' ? 4500 : 3000);
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
  }

  show(name) {
    this.screen = name;
    $$('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    this.picker && this.picker.close();
    if (name !== 'table') this.music && this.music.closePanel();
    if (name === 'lobby') this.renderLobby();
  }

  applyTheme() {
    const t = this.settings.theme;
    const b = document.body;
    b.className = b.className
      .split(' ')
      .filter((c) => !/^(felt|back|face|rail)-/.test(c))
      .concat([`felt-${t.felt}`, `back-${t.back}`, `face-${t.face}`, `rail-${t.rail}`])
      .join(' ');
  }

  nickOf(code) {
    if (code === this.me.code) return this.me.nickname;
    const seat = this.room && this.room.seats.find((s) => s && s.pid === code);
    if (seat) return seat.nickname;
    const f = this.friends.friends.find((x) => x.code === code);
    return f ? f.nickname : code;
  }

  inputFocused() {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
  }

  // ------------------------------------------------------------ bağlantı
  // Bağlanılacak adres: online = ortak sunucu, local = bu bilgisayar (''), custom = özel adres
  effectiveUrl() {
    const s = this.settings;
    if (s.serverMode === 'custom' && s.serverUrl) return s.serverUrl;
    if (s.serverMode === 'online' && ONLINE_SERVER) return ONLINE_SERVER;
    return '';
  }

  profileKey() {
    return this.effectiveUrl() || 'local';
  }

  connect() {
    this.connectingSince = Date.now();
    this.net.connect(this.effectiveUrl(), this.settings.token, this.settings.nickname, () => this.settings.serverProfiles[this.profileKey()] || null);
  }

  // Sunucu sıfırlanırsa geri yüklenebilsin diye son durumu bu bilgisayarda tut
  rememberProfile(patch) {
    const key = this.profileKey();
    const cur = this.settings.serverProfiles[key] || {};
    this.settings.serverProfiles[key] = { ...cur, ...patch };
    this.saveSettings();
  }

  serverLabel() {
    const s = this.settings;
    if (s.serverMode === 'online' && ONLINE_SERVER) return 'Online sunucu';
    if (s.serverMode === 'custom' && s.serverUrl) return s.serverUrl.replace(/^https?:\/\//, '');
    return 'Bu bilgisayar';
  }

  async switchServer(mode, url) {
    const s = this.settings;
    if (this.room && !confirm('Masadan çıkıp sunucu değiştirilsin mi?')) return false;
    s.serverMode = mode;
    if (mode === 'custom') {
      s.serverUrl = url;
      s.recentServers = [url, ...(s.recentServers || []).filter((x) => x !== url)].slice(0, 6);
    }
    await this.saveSettings();
    this.room = null;
    this.music.setActive(false);
    this.lobby = [];
    this.show('menu');
    this.connect();
    return true;
  }

  bindNet() {
    const n = this.net;
    n.onStatus = (st, detail) => {
      const dot = $$('[data-bind=conndot]');
      dot.forEach((d) => (d.className = 'dot ' + (st === 'online' ? 'on' : st === 'connecting' ? 'wait' : 'off')));
      const waking = this.effectiveUrl() && Date.now() - (this.connectingSince || 0) > 4000;
      const txt =
        st === 'online'
          ? `Bağlı: ${this.serverLabel()}`
          : waking
            ? `${this.serverLabel()} uyanıyor, 1 dakika kadar sürebilir…`
            : st === 'connecting'
              ? `Bağlanıyor: ${this.serverLabel()}…`
              : `Bağlantı yok: ${this.serverLabel()}${detail ? ' (' + detail + ')' : ''}`;
      if (st === 'online') this.connectingSince = Date.now();
      $$('[data-bind=connText]').forEach((d) => (d.innerHTML = `${esc(txt)} <button class="btn sm" data-act="server" style="margin-left:8px">Sunucu değiştir</button>`));
      if (st === 'offline' && this.screen === 'table') this.toast('Sunucu bağlantısı koptu, yeniden bağlanılıyor…', 'error');
    };
    n.onHello = (hello) => {
      this.features = hello.features || {};
      this.setProfile(hello.profile);
      if (!hello.profile.roomId && this.screen === 'table') {
        this.room = null;
        this.music.setActive(false);
        this.show('menu');
      }
    };
    n.on('profile', (p) => this.setProfile(p));
    n.on('lobby', (list) => {
      this.lobby = list;
      if (this.screen === 'lobby') this.renderLobby();
    });
    n.on('room:state', (st) => this.onRoomState(st));
    n.on('room:chatHistory', (list) => {
      $('#chat-log').innerHTML = '';
      list.forEach((m) => this.appendChat($('#chat-log'), m, false));
    });
    n.on('room:chat', (m) => {
      this.appendChat($('#chat-log'), m, true);
      if (m.kind !== 'system' && m.from !== this.me.code) sfx.msg();
    });
    n.on('room:left', (d) => {
      this.room = null;
      this.music.setActive(false);
      if (d && d.reason === 'atıldı') this.toast('Masadan atıldın', 'error');
      if (this.screen === 'table') this.show(this.lobby ? 'lobby' : 'menu');
    });
    n.on('music', (m) => this.music.setState(m));
    n.on('friends', (f) => {
      this.friends = f;
      if (f && f.friends) this.rememberProfile({ friends: f.friends.map((x) => x.code).concat(f.claims || []) });
      this.updateBadges();
      this.refreshFriendsModal && this.refreshFriendsModal();
    });
    n.on('dm', (m) => this.onDm(m));
  }

  setProfile(p) {
    const prevNick = this.me.nickname;
    this.me = p;
    this.rememberProfile(Array.isArray(p.friends) ? { chips: p.chips, friends: p.friends } : { chips: p.chips });
    $$('[data-bind=nickname]').forEach((e) => (e.textContent = p.nickname));
    $$('[data-bind=code]').forEach((e) => (e.textContent = p.code));
    $$('[data-bind=chips]').forEach((e) => (e.textContent = fmt(p.chips)));
    $$('[data-bind=avatar]').forEach((e) => (e.textContent = (p.nickname || '?').slice(0, 1).toUpperCase()));
    if (p.nickname && p.nickname !== prevNick && p.nickname !== this.settings.nickname) {
      this.settings.nickname = p.nickname;
      this.saveSettings();
    }
    if (this.room) this.renderControls();
  }

  // ------------------------------------------------------------ genel olaylar
  bindGlobal() {
    $('#nick-go').addEventListener('click', () => this.submitFirstNick());
    $('#nick-input').addEventListener('keydown', (e) => e.key === 'Enter' && this.submitFirstNick());

    stage.addEventListener('click', (e) => {
      const go = e.target.closest('[data-go]');
      if (go) {
        if (go.dataset.go === 'lobby' && this.net.status !== 'online') return this.toast('Sunucuya bağlı değilsin', 'error');
        this.show(go.dataset.go);
        return;
      }
      const act = e.target.closest('[data-act]');
      if (act) return this.action(act.dataset.act, act);
      const add = e.target.closest('[data-add]');
      if (add && add.tagName === 'BUTTON' && this.screen === 'menu') return this.addChips(Number(add.dataset.add));
    });

    // Masa kontrolleri
    $('#btn-start').onclick = async () => {
      const r = await this.net.call('room:start');
      if (!r.ok) this.toast(r.error, 'error');
    };
    $$('.pchip').forEach((b) => {
      b.addEventListener('click', () => this.addPending(Number(b.dataset.chip)));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.addPending(-Number(b.dataset.chip));
      });
    });
    $('#btn-bet-clear').onclick = () => this.setPending(0);
    $('#btn-bet-repeat').onclick = () => this.setPending(this.settings.lastBet || 0);
    $('#btn-bet-x2').onclick = () => this.setPending(this.betPending * 2);
    $('#btn-bet-place').onclick = () => this.placeBet();
    $('#btn-bet-cancel').onclick = async () => {
      const r = await this.net.call('game:clearBet');
      if (!r.ok) this.toast(r.error, 'error');
    };
    $('#btn-ins-yes').onclick = () => this.insurance(true);
    $('#btn-ins-no').onclick = () => this.insurance(false);
    $$('[data-action]').forEach((b) => b.addEventListener('click', () => this.play(b.dataset.action)));

    // Sohbet
    const chatIn = $('#chat-input');
    const sendChat = () => {
      const t = chatIn.value.trim();
      if (!t) return;
      this.sendRoomChat({ kind: 'text', text: t });
      chatIn.value = '';
    };
    $('#chat-send').onclick = sendChat;
    chatIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendChat();
      if (e.key === 'Escape') chatIn.blur();
    });
    $('[data-picker=chat]').addEventListener('click', (e) =>
      this.picker.toggle(e.currentTarget, {
        insert: (t) => {
          chatIn.value += t;
          chatIn.focus();
        },
        send: (m) => this.sendRoomChat(m),
      })
    );

    // Klavye kısayolları
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const modals = $$('.modal-back');
        if (modals.length) {
          modals[modals.length - 1].__close();
          return;
        }
        if (!this.picker.el.classList.contains('hidden')) return this.picker.close();
        if (this.music.isOpen()) return this.music.closePanel();
      }
      if (this.inputFocused() || $$('.modal-back').length) return;
      if (this.screen !== 'table' || !this.room) return;
      const map = { h: 'hit', s: 'stand', d: 'double', p: 'split', r: 'surrender' };
      const a = map[e.key.toLowerCase()];
      if (a) {
        const btn = $(`[data-action=${a}]`);
        if (btn && !btn.disabled && $('#ctl-play').classList.contains('show')) this.play(a);
      } else if (e.key === 'Enter') {
        if ($('#ctl-bet').classList.contains('show')) this.placeBet();
        else $('#chat-input').focus();
      }
    });
  }

  async submitFirstNick() {
    const n = $('#nick-input').value.trim();
    if (n.length < 2) return ($('#nick-err').textContent = 'En az 2 karakter olmalı');
    this.settings.nickname = n.slice(0, 20);
    await this.saveSettings();
    this.show('menu');
    this.connect();
  }

  action(act, el) {
    switch (act) {
      case 'create':
        return this.needOnline() && this.openCreateTable();
      case 'solo':
        return this.needOnline() && this.startSolo();
      case 'friends':
        return this.needOnline() && this.openFriends();
      case 'settings':
        return this.openSettings();
      case 'rules':
        return this.openRules();
      case 'quit':
        return desktop ? desktop.quit() : window.close();
      case 'nick':
        return this.openSettings('profil');
      case 'server':
        return this.openSettings('baglanti');
      case 'copycode':
        return this.copy(this.me.code, 'Arkadaş kodun kopyalandı');
      case 'addcustom':
        return this.addChips(Number($('#chip-custom').value));
      case 'leave':
        return this.leaveRoom();
      case 'music':
        return this.music.togglePanel();
      case 'invite':
        return this.openFriends(true);
      case 'join':
        return this.joinRoom(el.dataset.room, el.dataset.locked === '1');
      default:
        return null;
    }
  }

  needOnline() {
    if (this.net.status !== 'online') {
      this.toast('Sunucuya bağlı değilsin. Ayarlar > Bağlantı kısmını kontrol et.', 'error');
      return false;
    }
    return true;
  }

  copy(text, msg) {
    if (desktop) desktop.copy(text);
    else navigator.clipboard && navigator.clipboard.writeText(text);
    this.toast(msg || 'Kopyalandı', 'ok');
  }

  async addChips(amount) {
    if (!this.needOnline()) return;
    if (!Number.isFinite(amount) || amount <= 0) return this.toast('Geçerli bir miktar yaz', 'error');
    const r = await this.net.call('chips:add', Math.floor(amount));
    if (!r.ok) return this.toast(r.error, 'error');
    sfx.chip();
    this.toast(`+${fmt(amount)} çip eklendi`, 'ok');
    $('#chip-custom').value = '';
  }

  menuDecor() {
    const box = $('.menu-bg-cards');
    const cards = [
      { r: 'A', s: 'S', x: 1080, y: 760, rot: -18 },
      { r: 'K', s: 'H', x: 1180, y: 790, rot: 8 },
      { r: 'Q', s: 'D', x: 30, y: 900, rot: -30 },
      { r: '10', s: 'C', x: 1660, y: 80, rot: 22 },
    ];
    box.innerHTML = cards
      .map((c) => `<div style="position:absolute;left:${c.x}px;top:${c.y}px;transform:rotate(${c.rot}deg);--cw:150px;--ch:210px">${cardHTML(c)}</div>`)
      .join('');
  }

  // ------------------------------------------------------------ modal
  modal({ title, body, foot = '', cls = '', onClose }) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal ${cls}"><div class="modal-head"><h3>${title}</h3><button class="icon-btn big" data-close>✕</button></div><div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
    $('#modal-root').appendChild(back);
    const close = () => {
      back.remove();
      onClose && onClose();
    };
    back.__close = close;
    back.querySelector('[data-close]').onclick = close;
    back.addEventListener('mousedown', (e) => {
      if (e.target === back) close();
    });
    back.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') e.stopPropagation();
    });
    return { el: back, close, $: (s) => back.querySelector(s), $$: (s) => [...back.querySelectorAll(s)] };
  }

  prompt(title, label, { password = false, value = '' } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const m = this.modal({
        title,
        cls: 'narrow',
        body: `<div class="field"><label>${label}</label><input class="input" type="${password ? 'password' : 'text'}" value="${esc(value)}" data-in></div>`,
        foot: `<button class="btn" data-cancel>Vazgeç</button><button class="btn gold" data-ok>Tamam</button>`,
        onClose: () => !done && resolve(null),
      });
      const inp = m.$('[data-in]');
      setTimeout(() => inp.focus(), 30);
      const ok = () => {
        done = true;
        m.close();
        resolve(inp.value);
      };
      m.$('[data-ok]').onclick = ok;
      m.$('[data-cancel]').onclick = () => m.close();
      inp.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
    });
  }

  // ------------------------------------------------------------ lobi
  renderLobby() {
    const box = $('#lobby-list');
    const f = ($('#lobby-filter').value || '').toLowerCase();
    if (!$('#lobby-filter').__bound) {
      $('#lobby-filter').__bound = true;
      $('#lobby-filter').addEventListener('input', () => this.renderLobby());
    }
    const list = this.lobby.filter((r) => !f || r.name.toLowerCase().includes(f) || (r.hostName || '').toLowerCase().includes(f));
    if (!list.length) {
      box.innerHTML = `<div class="lobby-empty">Şu an açık masa yok.<br><br><button class="btn gold big" data-act="create">➕ İlk masayı sen aç</button></div>`;
      return;
    }
    box.innerHTML = list
      .map(
        (r) => `
      <div class="table-card">
        <div class="mini-felt"><div class="mini-seats">${Array.from({ length: r.maxPlayers }, (_, i) => `<div class="mini-seat ${i < r.players ? 'full' : ''}"></div>`).join('')}</div></div>
        <h3>${r.locked ? '🔒' : '🟢'} ${esc(r.name)}</h3>
        <div class="meta">Kurucu: <b>${esc(r.hostName)}</b> • ${r.players}/${r.maxPlayers} oyuncu<br>
        ${r.rules.decks} deste • ${r.rules.hitSoft17 ? 'Soft 17 çeker' : 'Soft 17 durur'} • ${r.rules.surrender ? 'Teslim var' : 'Teslim yok'}<br>
        Bahis: ${shortFmt(r.rules.minBet)} – ${shortFmt(r.rules.maxBet)}</div>
        <div class="tc-bottom"><span class="status-pill ${r.started ? 'live' : ''}">${r.started ? '● Oyunda (' + (PHASE_TEXT[r.phase] || '') + ')' : 'Başlamayı bekliyor'}</span><div class="grow"></div>
        <button class="btn gold" data-act="join" data-room="${r.id}" data-locked="${r.locked ? 1 : 0}" ${r.players >= r.maxPlayers ? 'disabled' : ''}>${r.players >= r.maxPlayers ? 'Dolu' : 'Katıl'}</button></div>
      </div>`
      )
      .join('');
  }

  async joinRoom(roomId, locked, invited = false) {
    if (!this.needOnline()) return;
    let password = '';
    let r = await this.net.call('room:join', { roomId, password });
    if (!r.ok && locked && !invited && /Şifre/.test(r.error)) {
      password = await this.prompt('Şifreli masa', 'Masanın şifresini gir:', { password: true });
      if (password == null) return;
      r = await this.net.call('room:join', { roomId, password });
    }
    if (!r.ok) return this.toast(r.error, 'error');
    this.enterTable();
  }

  async startSolo() {
    const r = await this.net.call('room:create', { solo: true, name: 'Tek kişilik masa' });
    if (!r.ok) return this.toast(r.error, 'error');
    this.enterTable();
  }

  openCreateTable() {
    const m = this.modal({
      title: '➕ Masa Aç',
      body: `
        <div class="field"><label>Masa adı</label><input class="input" data-name maxlength="32" value="${esc(this.me.nickname)} masası"></div>
        <div class="field"><label>Şifre (boş bırakırsan herkes katılabilir)</label><input class="input" data-pw maxlength="64" type="password" placeholder="İsteğe bağlı"></div>
        <div class="grid2">
          <div class="field"><label>Deste sayısı</label><div class="seg" data-seg="decks">${[1, 2, 4, 6, 8].map((d) => `<button data-v="${d}" class="${d === 6 ? 'on' : ''}">${d}</button>`).join('')}</div></div>
          <div class="field"><label>Kurpiyer soft 17’de</label><div class="seg" data-seg="h17"><button data-v="0" class="on">Durur (S17)</button><button data-v="1">Çeker (H17)</button></div></div>
          <div class="field"><label>Teslim olma (late surrender)</label><div class="seg" data-seg="sur"><button data-v="1" class="on">Var</button><button data-v="0">Yok</button></div></div>
          <div class="field"><label>Bahis aralığı</label><div class="row" style="margin:0"><input class="input" data-min type="number" value="10" min="1" style="width:140px"> – <input class="input" data-max type="number" value="100000" min="1" style="width:180px"></div></div>
        </div>
        <div class="hint muted small">Blackjack 3:2 öder • Sigorta 2:1 • Bölmeden sonra ikiye katlama serbest • En fazla 4 el’e bölme • Bölünen As’lara tek kart.</div>`,
      foot: `<button class="btn" data-close2>Vazgeç</button><button class="btn gold" data-ok>Masayı Aç</button>`,
    });
    m.$$('[data-seg]').forEach((seg) =>
      seg.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      })
    );
    const segVal = (k) => m.$(`[data-seg=${k}] .on`).dataset.v;
    m.$('[data-close2]').onclick = () => m.close();
    m.$('[data-ok]').onclick = async () => {
      const r = await this.net.call('room:create', {
        name: m.$('[data-name]').value,
        password: m.$('[data-pw]').value || null,
        rules: {
          decks: Number(segVal('decks')),
          hitSoft17: segVal('h17') === '1',
          surrender: segVal('sur') === '1',
          minBet: Number(m.$('[data-min]').value),
          maxBet: Number(m.$('[data-max]').value),
        },
      });
      if (!r.ok) return this.toast(r.error, 'error');
      m.close();
      this.enterTable();
    };
  }

  enterTable() {
    if (this.screen === 'table') return;
    this.seenCards.clear();
    this.betPending = 0;
    this.lastResultHand = -1;
    this.show('table');
    this.music.setActive(true);
    if (this.room) this.renderTable();
  }

  async leaveRoom() {
    const playing = this.room && this.room.round && this.room.round.players.some((p) => p.pid === this.me.code) && this.room.phase !== 'results';
    if (playing && !confirm('Elin devam ediyor. Çıkarsan elin otomatik "DUR" oynanır ve sonucu çiplerine yansır. Çıkmak istiyor musun?')) return;
    const wasSolo = !!(this.room && this.room.solo);
    await this.net.call('room:leave');
    this.room = null;
    this.music.setActive(false);
    this.show(wasSolo ? 'menu' : 'lobby');
  }

  // ------------------------------------------------------------ masa
  onRoomState(st) {
    const prev = this.room;
    this.room = st;
    if (this.screen !== 'table') this.enterTable();
    // Yeni tur: bekleyen bahis
    if (st.phase === 'betting' && (!prev || prev.phase !== 'betting')) {
      const mySeat = st.seats.find((s) => s && s.pid === this.me.code);
      if (mySeat && !mySeat.bet) this.betPending = Math.min(this.settings.lastBet || st.rules.minBet, this.me.chips);
    }
    this.renderTable();
  }

  mySeat() {
    return this.room && this.room.seats.find((s) => s && s.pid === this.me.code);
  }

  myRoundPlayer() {
    return this.room && this.room.round && this.room.round.players.find((p) => p.pid === this.me.code);
  }

  seatPos(i) {
    // Koltuk 0 kurpiyerin solunda (ekranın sağında) — ilk oynayan
    const theta = ((18 + i * 24) * Math.PI) / 180;
    return { x: 694 + 600 * Math.cos(theta), y: 170 + 540 * Math.sin(theta) };
  }

  cardKey(scope, idx, c) {
    return `${this.room.handNo}|${scope}|${idx}|${c.hidden ? 'X' : c.r + c.s}`;
  }

  renderCards(scope, cards) {
    let html = '';
    let newCard = false;
    cards.forEach((c, i) => {
      const k = this.cardKey(scope, i, c);
      let cls = '';
      if (!this.seenCards.has(k)) {
        const wasHidden = !c.hidden && this.seenCards.has(`${this.room.handNo}|${scope}|${i}|X`);
        cls = wasHidden ? 'flip' : 'anim';
        this.seenCards.add(k);
        newCard = true;
      }
      html += cardHTML(c, cls);
    });
    if (newCard) this._newCard = true;
    return html;
  }

  renderTable() {
    const st = this.room;
    if (!st) return;
    this._newCard = false;
    if (this.seenCards.size > 600) this.seenCards.clear();
    $('#t-name').textContent = st.solo ? 'Tek Kişilik Masa' : st.name;
    $('#t-lock').textContent = st.locked ? '🔒' : '';
    const r = st.rules;
    $('#t-rules').textContent = `${r.decks} deste • ${r.hitSoft17 ? 'H17' : 'S17'} • BJ 3:2 • Bahis ${shortFmt(r.minBet)}–${shortFmt(r.maxBet)}`;
    $('#felt-arc-text').textContent = 'BLACKJACK 3:2 ÖDER';
    $('#felt-sub').textContent = `Kurpiyer soft 17'de ${r.hitSoft17 ? 'çeker' : 'durur'} • Sigorta 2:1 öder`;
    $('#shoe-info').textContent = `${st.shoe.decks} deste • ${st.shoe.remaining} kart`;
    $('[data-act=invite]').classList.toggle('hidden', !!st.solo);

    // Kurpiyer
    const rd = st.round;
    if (rd) {
      $('#dealer-cards').innerHTML = this.renderCards('d', rd.dealer.cards);
      const dt = rd.dealer;
      $('#dealer-total').textContent = dt.cards.length ? (dt.blackjack ? 'BLACKJACK' : dt.total > 21 ? `${dt.total} BATTI` : dt.soft && dt.total < 21 && dt.revealed ? `${dt.total - 10}/${dt.total}` : String(dt.total)) : '';
    } else {
      $('#dealer-cards').innerHTML = '';
      $('#dealer-total').textContent = '';
    }

    // Koltuklar
    const seatsEl = $('#seats');
    let html = '';
    const turnPid = rd && rd.turn ? rd.turn.pid : null;
    for (let i = 0; i < 7; i++) {
      const s = st.seats[i];
      const pos = this.seatPos(i);
      if (!s) {
        html += `<div class="seat empty" style="left:${pos.x}px;top:${pos.y}px"><div class="plate">Boş koltuk</div></div>`;
        continue;
      }
      const rp = rd && rd.players.find((p) => p.pid === s.pid);
      const isMe = s.pid === this.me.code;
      const nh = rp ? rp.hands.length : 0;
      const cls = ['seat', isMe ? 'me' : '', turnPid === s.pid ? 'active' : '', s.present ? '' : 'away', nh >= 3 ? 'split3' : nh === 2 ? 'split2' : ''].join(' ');
      let hands = '';
      if (rp) {
        hands = rp.hands
          .map((h, hi) => {
            const cur = turnPid === s.pid && rd.turn.handIndex === hi;
            const total = h.natural ? 'BJ' : h.busted ? `${h.total}` : h.soft && h.total < 21 && !h.done ? `${h.total - 10}/${h.total}` : `${h.total}`;
            const res = h.result ? `<span class="result ${h.result}">${RESULT_TEXT[h.result]}</span>` : '';
            return `<div class="handbox ${cur ? 'cur' : ''}"><div class="hand">${this.renderCards(`p${s.seat}h${hi}`, h.cards)}</div>
              <div class="hand-info"><span class="total-badge">${total}</span><span class="bet-chip small" style="background:${chipColor(h.bet)}">${shortFmt(h.bet)}</span>${h.doubled ? '<span title="İkiye katlandı">×2</span>' : ''}${res}</div></div>`;
          })
          .join('');
        if (rp.insurance) hands += `<div class="handbox"><span class="bet-chip small ins" title="Sigorta">S ${shortFmt(rp.insurance)}</span></div>`;
      } else if (s.bet) {
        hands = `<div class="handbox"><span class="bet-chip" style="background:${chipColor(s.bet)}">${shortFmt(s.bet)}</span></div>`;
      } else if (st.round && s.present) {
        hands = `<div class="handbox muted small">Sonraki turu bekliyor</div>`;
      }
      let timer = '';
      if (turnPid === s.pid && st.deadline) timer = `<div class="timer"><i data-deadline="${st.deadline}" data-total="${st.timing.turnMs}"></i></div>`;
      const net = rp && rp.net != null && st.phase === 'results' ? `<div class="net ${rp.net > 0 ? 'plus' : rp.net < 0 ? 'minus' : ''}">${rp.net > 0 ? '+' : ''}${fmt(rp.net)}</div>` : '';
      const canKick = st.hostId === this.me.code && !isMe && !st.solo && s.present;
      html += `<div class="${cls}" style="left:${pos.x}px;top:${pos.y}px">
        <div class="hands">${hands}</div>
        <div class="plate">
          <div class="tags">${s.isHost ? '<span class="tag host">👑</span>' : ''}${s.isDJ ? '<span class="tag">🎧</span>' : ''}</div>
          ${canKick ? `<button class="kick" data-kick="${s.pid}" title="Masadan at">Masadan at</button>` : ''}
          <div class="nick">${esc(s.nickname)}${isMe ? ' (sen)' : ''}${s.present ? '' : ' 💤'}</div>
          <div class="schips">${fmt(s.chips)}</div>${net}${timer}
        </div></div>`;
    }
    seatsEl.innerHTML = html;
    seatsEl.querySelectorAll('[data-kick]').forEach(
      (b) =>
        (b.onclick = async () => {
          if (!confirm(`${this.nickOf(b.dataset.kick)} masadan atılsın mı?`)) return;
          const res = await this.net.call('room:kick', b.dataset.kick);
          if (!res.ok) this.toast(res.error, 'error');
        })
    );
    if (this._newCard) sfx.card();

    // Sıra bende mi?
    const tk = rd && rd.turn ? `${st.handNo}:${rd.turn.pid}:${rd.turn.handIndex}` : null;
    if (tk && tk !== this.lastTurnKey && rd.turn.pid === this.me.code) sfx.turn();
    this.lastTurnKey = tk;

    // Sonuç sesi
    if (st.phase === 'results' && this.lastResultHand !== st.handNo) {
      this.lastResultHand = st.handNo;
      const me = this.myRoundPlayer();
      if (me) {
        if (me.hands.some((h) => h.result === 'blackjack')) sfx.bj();
        else if (me.net > 0) sfx.win();
        else if (me.net < 0) sfx.lose();
        if (me.totalReturn > 0 || me.net !== 0) this.settings.lastBet = me.hands[0] ? Math.max(st.rules.minBet, me.hands[0].bet / (me.hands[0].doubled ? 2 : 1)) : this.settings.lastBet;
        this.saveSettings();
      }
    }
    this.renderCenter();
    this.renderControls();
  }

  renderCenter() {
    const st = this.room;
    const el = $('#center-msg');
    const secs = st.deadline ? Math.max(0, Math.ceil((st.deadline - this.net.now()) / 1000)) : null;
    const timer = secs != null ? `<span class="big-timer" data-cd="${st.deadline}">${secs}</span>` : '';
    const me = this.myRoundPlayer();
    switch (st.phase) {
      case 'lobby':
        el.innerHTML = `Oyuncular bekleniyor<span class="sub">${st.seats.filter(Boolean).length}/7 oyuncu masada</span>`;
        break;
      case 'betting':
        el.innerHTML = `Bahislerinizi koyun ${timer}<span class="sub">${st.shoe.justShuffled ? 'Deste yeni karıştırıldı • ' : ''}Herkes bahsini koyunca kartlar dağıtılır</span>`;
        break;
      case 'insurance':
        el.innerHTML = `Sigorta? ${timer}<span class="sub">Kurpiyer As gösteriyor</span>`;
        break;
      case 'playing': {
        const t = st.round.turn;
        el.innerHTML = t ? (t.pid === this.me.code ? `Sıra sende! ${timer}` : `Sıra: ${esc(this.nickOf(t.pid))} ${timer}`) : '';
        break;
      }
      case 'dealer':
        el.innerHTML = 'Kurpiyer oynuyor…';
        break;
      case 'results':
        if (me && me.net != null) el.innerHTML = me.net > 0 ? `Kazandın! <span style="color:#6ff0a4">+${fmt(me.net)}</span>` : me.net < 0 ? `Kaybettin <span style="color:#ff8a8a">${fmt(me.net)}</span>` : 'Berabere';
        else el.innerHTML = st.round && st.round.dealerBlackjack ? 'Kurpiyerde Blackjack!' : 'El bitti';
        break;
      default:
        el.innerHTML = '';
    }
  }

  renderControls() {
    const st = this.room;
    if (!st) return;
    const show = (id) => $$('#controls .ctl').forEach((c) => c.classList.toggle('show', c.id === id));
    const seat = this.mySeat();
    const me = this.myRoundPlayer();
    const isHost = st.hostId === this.me.code;
    if (st.phase === 'lobby') {
      if (isHost) {
        show('ctl-start');
        $('#start-text').textContent = st.seats.filter(Boolean).length > 1 ? 'Herkes hazır olunca başlat.' : 'Tek başına da başlatabilirsin, arkadaşların sonradan katılabilir.';
      } else {
        show('ctl-wait');
        $('#wait-text').textContent = 'Masa yöneticisinin oyunu başlatması bekleniyor…';
      }
      return;
    }
    if (st.phase === 'betting' && seat) {
      show('ctl-bet');
      const placed = seat.bet || 0;
      $('#bet-pending').textContent = fmt(this.betPending);
      const avail = this.me.chips + placed;
      $$('.pchip').forEach((b) => (b.disabled = Number(b.dataset.chip) + this.betPending > Math.min(avail, st.rules.maxBet)));
      $('#btn-bet-place').textContent = placed ? (this.betPending === placed ? `✓ Bahis: ${fmt(placed)}` : 'Bahsi Güncelle') : 'Bahis Koy';
      $('#btn-bet-place').disabled = this.betPending < st.rules.minBet || this.betPending > avail || (placed && this.betPending === placed);
      $('#btn-bet-cancel').classList.toggle('hidden', !placed);
      if (avail < st.rules.minBet) {
        show('ctl-wait');
        $('#wait-text').textContent = `Çipin yetersiz (en az ${fmt(st.rules.minBet)}). Masadan çıkıp ana menüden çip ekleyebilirsin.`;
      }
      return;
    }
    if (st.phase === 'insurance' && me && !me.insuranceDecided) {
      show('ctl-ins');
      const natural = me.hands[0] && me.hands[0].natural;
      const cost = Math.floor(me.hands[0].bet / 2);
      $('#ins-text').textContent = natural
        ? `Blackjack’in var! Eşit para (bahsin kadar kesin kazanç) ister misin? (${fmt(cost)} sigorta)`
        : `Kurpiyer As gösteriyor. Sigorta (${fmt(cost)} çip, 2:1 öder) ister misin?`;
      $('#btn-ins-yes').textContent = natural ? 'Eşit Para' : 'Sigorta Al';
      $('#btn-ins-yes').disabled = this.me.chips < cost || cost <= 0;
      return;
    }
    if (st.phase === 'playing' && st.round.turn && st.round.turn.pid === this.me.code) {
      show('ctl-play');
      const legal = st.round.turn.legal;
      const hand = me.hands[st.round.turn.handIndex];
      $$('[data-action]').forEach((b) => {
        const a = b.dataset.action;
        const cost = a === 'double' || a === 'split' ? hand.bet : 0;
        b.disabled = !legal.includes(a) || cost > this.me.chips;
        b.title = cost > this.me.chips && legal.includes(a) ? 'Yetersiz çip' : '';
      });
      return;
    }
    show('ctl-wait');
    let t = '';
    if (!seat) t = 'İzliyorsun';
    else if (st.round && !me) t = 'Bu tur oyunda değilsin, sonraki turda bahis koyabilirsin.';
    else if (st.phase === 'insurance') t = 'Diğer oyuncuların sigorta kararı bekleniyor…';
    else if (st.phase === 'playing') t = `${esc(this.nickOf(st.round.turn && st.round.turn.pid))} oynuyor…`;
    else if (st.phase === 'dealer') t = 'Kurpiyer kartlarını açıyor…';
    else if (st.phase === 'results') t = 'Yeni el birazdan başlıyor…';
    $('#wait-text').textContent = t;
  }

  tickTimers() {
    if (this.screen !== 'table' || !this.room) return;
    const now = this.net.now();
    $$('[data-deadline]').forEach((i) => {
      const left = Math.max(0, Number(i.dataset.deadline) - now);
      i.style.transform = `scaleX(${Math.min(1, left / Number(i.dataset.total))})`;
    });
    $$('[data-cd]').forEach((s) => (s.textContent = Math.max(0, Math.ceil((Number(s.dataset.cd) - now) / 1000))));
  }

  addPending(v) {
    this.setPending(this.betPending + v);
    sfx.chip();
  }

  setPending(v) {
    const st = this.room;
    if (!st) return;
    const seat = this.mySeat();
    const avail = this.me.chips + ((seat && seat.bet) || 0);
    this.betPending = Math.max(0, Math.min(Math.floor(v), avail, st.rules.maxBet));
    this.renderControls();
  }

  async placeBet() {
    if (!this.room || this.room.phase !== 'betting') return;
    const r = await this.net.call('game:bet', this.betPending);
    if (!r.ok) return this.toast(r.error, 'error');
    this.settings.lastBet = this.betPending;
    this.saveSettings();
    sfx.chip();
  }

  async insurance(take) {
    const r = await this.net.call('game:insurance', take);
    if (!r.ok) this.toast(r.error, 'error');
  }

  async play(action) {
    $$('[data-action]').forEach((b) => (b.disabled = true));
    const r = await this.net.call('game:action', action);
    if (!r.ok) {
      this.toast(r.error, 'error');
      this.renderControls();
    }
  }

  updateMusicButton() {
    const b = $('[data-act=music]');
    const cur = this.music.state && this.music.state.current;
    if (b) b.textContent = cur ? '🎵 Çalıyor' : '🎵 Müzik';
  }

  // ------------------------------------------------------------ sohbet
  async sendRoomChat(msg) {
    const r = await this.net.call('room:chat', msg);
    if (!r.ok) this.toast(r.error, 'error');
  }

  msgHTML(m) {
    const mine = m.from === this.me.code;
    if (m.kind === 'system') return `<div class="msg system">${esc(m.text)}</div>`;
    const who = `<span class="who">${esc(m.nickname)}:</span>`;
    if (m.kind === 'text') return `<div class="msg ${mine ? 'mine' : ''}">${who}${esc(m.text)}</div>`;
    if (m.kind === 'invite') {
      return `<div class="msg invite">${who}seni <b>${esc(m.roomName)}</b> masasına davet etti 🃏 ${mine ? '' : `<button class="btn sm gold" data-join-invite="${esc(m.roomId)}">Katıl</button>`}</div>`;
    }
    if (m.url) {
      const u = this.net.abs(m.url);
      return `<div class="msg ${mine ? 'mine' : ''}">${who}<span class="fav" data-fav="${esc(m.url)}" data-kind="${esc(m.kind)}" title="Koleksiyonuma ekle">★</span><img class="media" referrerpolicy="no-referrer" src="${esc(u)}" onerror="this.replaceWith(Object.assign(document.createElement('i'),{textContent:'(görsel yüklenemedi)'}))"></div>`;
    }
    const emojiOnly = /^\p{Extended_Pictographic}+$/u.test(m.text || '');
    return `<div class="msg ${mine ? 'mine' : ''}">${who}<br><span class="sticker-text ${emojiOnly ? 'emoji-only' : ''}">${esc(m.text)}</span></div>`;
  }

  appendChat(log, m, scroll) {
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    log.insertAdjacentHTML('beforeend', this.msgHTML(m));
    const el = log.lastElementChild;
    const fav = el.querySelector('[data-fav]');
    if (fav) fav.onclick = () => this.addToCollection({ kind: fav.dataset.kind, url: fav.dataset.fav });
    const inv = el.querySelector('[data-join-invite]');
    if (inv) inv.onclick = () => this.acceptInvite(inv.dataset.joinInvite);
    el.querySelectorAll('img').forEach((img) => img.addEventListener('load', () => nearBottom && (log.scrollTop = log.scrollHeight)));
    while (log.children.length > 200) log.firstElementChild.remove();
    if (scroll === false || nearBottom || m.from === this.me.code) log.scrollTop = log.scrollHeight;
  }

  addToCollection(item) {
    const col = this.settings.collection;
    if (item.url && col.some((c) => c.url === item.url)) return this.toast('Zaten koleksiyonunda', 'ok');
    if (col.length >= 120) return this.toast('Koleksiyon dolu (120). Birkaçını sil.', 'error');
    col.unshift({ id: Math.random().toString(36).slice(2, 12), ...item });
    this.saveSettings();
    this.toast('Koleksiyonuna eklendi ★', 'ok');
  }

  // ------------------------------------------------------------ arkadaşlar / DM
  updateBadges() {
    const req = this.friends.incoming.length;
    let unread = 0;
    for (const v of this.unread.values()) unread += v;
    const n = req + unread;
    $$('[data-badge=friends]').forEach((b) => (b.textContent = n ? String(n) : ''));
  }

  onDm(m) {
    const other = m.from === this.me.code ? m.to : m.from;
    if (!this.dms.has(other)) this.dms.set(other, null); // geçmiş yüklenmemiş
    const list = this.dms.get(other);
    if (list) list.push(m);
    if (this.openDm === other) {
      const log = $('.dm-log');
      if (log) this.appendChat(log, m, true);
    } else if (m.from !== this.me.code) {
      this.unread.set(other, (this.unread.get(other) || 0) + 1);
      this.updateBadges();
      this.refreshFriendsModal && this.refreshFriendsModal();
      this.toast(m.kind === 'invite' ? `📩 ${m.nickname} seni masasına davet etti` : `💬 ${m.nickname}: ${m.kind === 'text' ? m.text.slice(0, 60) : m.kind === 'gif' ? 'GIF' : 'Sticker'}`);
      sfx.msg();
    }
  }

  async acceptInvite(roomId) {
    $$('.modal-back').forEach((m) => m.__close());
    if (this.room && this.room.id === roomId) return;
    if (this.room) {
      if (!confirm('Şu anki masadan çıkıp davet edilen masaya geçilsin mi?')) return;
      await this.net.call('room:leave');
    }
    this.joinRoom(roomId, false, true);
  }

  openFriends(inviteMode = false) {
    const m = this.modal({
      title: inviteMode ? '✉️ Arkadaşını Masaya Davet Et' : '👥 Arkadaşlar',
      cls: '',
      body: `<div class="field"><label>Arkadaş kodun (arkadaşlarına ver): <b style="color:var(--gold);letter-spacing:3px;font-size:24px">${esc(this.me.code)}</b> <button class="btn sm" data-copy>📋 Kopyala</button></label></div>
        <div class="field"><label>Arkadaş ekle (onun kodunu yaz)</label><div class="row" style="margin:0"><input class="input" style="flex:1;text-transform:uppercase" maxlength="7" data-code placeholder="ör. K7M2QX"><button class="btn gold" data-add>İstek Gönder</button></div>
        <div class="hint">Arkadaşlık ve mesajlar bağlı olduğun sunucuda geçerlidir. Aynı sunucuya bağlanan arkadaşlarını ekleyebilirsin.</div></div>
        <div data-list></div>`,
      onClose: () => (this.refreshFriendsModal = null),
    });
    m.$('[data-copy]').onclick = () => this.copy(this.me.code, 'Arkadaş kodun kopyalandı');
    const add = async () => {
      const code = m.$('[data-code]').value.trim().toUpperCase();
      if (!code) return;
      const r = await this.net.call('friends:request', code);
      if (!r.ok) return this.toast(r.error, 'error');
      this.toast('Arkadaşlık isteği gönderildi', 'ok');
      m.$('[data-code]').value = '';
    };
    m.$('[data-add]').onclick = add;
    m.$('[data-code]').addEventListener('keydown', (e) => e.key === 'Enter' && add());
    const render = () => {
      const f = this.friends;
      const inRoom = this.room && !this.room.solo;
      const row = (x, btns) => `<div class="friend-row"><span class="dot ${x.online ? 'on' : ''}"></span><div class="finfo"><div class="fname">${esc(x.nickname)} <span class="muted small">#${esc(x.code)}</span>${this.unread.get(x.code) ? ` <span class="badge">${this.unread.get(x.code)}</span>` : ''}</div>
        <div class="fsub">${x.online ? (x.room ? `Masada: ${esc(x.room.name)} ${x.room.locked ? '🔒' : ''} (${x.room.players}/7)` : x.solo ? 'Tek başına oynuyor' : 'Çevrimiçi') : 'Çevrimdışı'}</div></div>${btns}</div>`;
      let html = '';
      if (f.incoming.length) {
        html += `<div class="section-title">Gelen istekler</div>` + f.incoming.map((x) => row(x, `<button class="btn sm green" data-accept="${x.code}">Kabul</button><button class="btn sm danger" data-decline="${x.code}">Reddet</button>`)).join('');
      }
      html += `<div class="section-title">Arkadaşlar (${f.friends.length})</div>`;
      html += f.friends.length
        ? f.friends
            .sort((a, b) => b.online - a.online)
            .map((x) =>
              row(
                x,
                `${inRoom && x.online ? `<button class="btn sm gold" data-invite="${x.code}">Davet Et</button>` : ''}${x.room && (!this.room || this.room.id !== x.room.id) ? `<button class="btn sm" data-joinf="${x.room.id}" data-locked="${x.room.locked ? 1 : 0}">Masasına Git</button>` : ''}<button class="btn sm" data-dm="${x.code}">💬 Mesaj</button><button class="icon-btn" data-rm="${x.code}" title="Arkadaşlıktan çıkar">🗑️</button>`
              )
            )
            .join('')
        : '<div class="muted small" style="padding:10px 0">Henüz arkadaşın yok. Yukarıdan kodla ekle.</div>';
      if (f.outgoing.length) html += `<div class="section-title">Gönderilen istekler</div>` + f.outgoing.map((x) => row(x, `<span class="muted small">Bekliyor…</span>`)).join('');
      m.$('[data-list]').innerHTML = html;
      m.$$('[data-accept]').forEach((b) => (b.onclick = () => this.net.call('friends:respond', { code: b.dataset.accept, accept: true })));
      m.$$('[data-decline]').forEach((b) => (b.onclick = () => this.net.call('friends:respond', { code: b.dataset.decline, accept: false })));
      m.$$('[data-rm]').forEach(
        (b) =>
          (b.onclick = () => {
            if (confirm('Arkadaşlıktan çıkarılsın mı?')) this.net.call('friends:remove', b.dataset.rm);
          })
      );
      m.$$('[data-dm]').forEach((b) => (b.onclick = () => this.openDmModal(b.dataset.dm)));
      m.$$('[data-invite]').forEach(
        (b) =>
          (b.onclick = async () => {
            const r = await this.net.call('invite', b.dataset.invite);
            if (!r.ok) this.toast(r.error, 'error');
            else this.toast('Davet gönderildi', 'ok');
          })
      );
      m.$$('[data-joinf]').forEach(
        (b) =>
          (b.onclick = async () => {
            m.close();
            if (this.room) await this.net.call('room:leave');
            this.joinRoom(b.dataset.joinf, b.dataset.locked === '1');
          })
      );
    };
    this.refreshFriendsModal = render;
    render();
    this.net.call('friends:get').then((f) => {
      if (f && f.friends) {
        this.friends = f;
        render();
      }
    });
  }

  async openDmModal(code) {
    const name = this.nickOf(code);
    this.openDm = code;
    this.unread.delete(code);
    this.updateBadges();
    const m = this.modal({
      title: `💬 ${esc(name)}`,
      cls: 'narrow',
      body: `<div class="dm-wrap"><div class="dm-log"></div><div class="chat-input-row" style="padding:12px 0 0;border:none"><button class="icon-btn big" data-pk>😀</button><input class="input" data-in maxlength="400" placeholder="Mesaj yaz…"><button class="btn sm gold" data-send>Gönder</button></div></div>`,
      onClose: () => {
        this.openDm = null;
        this.picker.close();
        this.refreshFriendsModal && this.refreshFriendsModal();
      },
    });
    const log = m.$('.dm-log');
    const res = await this.net.call('dm:history', code);
    if (res && res.ok) {
      this.dms.set(code, res.messages);
      res.messages.forEach((x) => this.appendChat(log, x, false));
    }
    const send = async (msg) => {
      const r = await this.net.call('dm:send', { to: code, ...msg });
      if (!r.ok) this.toast(r.error, 'error');
    };
    const inp = m.$('[data-in]');
    const sendText = () => {
      const t = inp.value.trim();
      if (!t) return;
      send({ kind: 'text', text: t });
      inp.value = '';
    };
    m.$('[data-send]').onclick = sendText;
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && sendText());
    m.$('[data-pk]').onclick = (e) =>
      this.picker.toggle(e.currentTarget, {
        insert: (t) => {
          inp.value += t;
          inp.focus();
        },
        send,
      });
    setTimeout(() => inp.focus(), 30);
  }

  // ------------------------------------------------------------ kurallar
  openRules() {
    this.modal({
      title: '📖 Blackjack Kuralları',
      cls: 'wide',
      body: `<div class="rules-text">
        <h4>Amaç</h4>Kartlarının toplamını 21’i geçmeden kurpiyerden yüksek yapmak. 21’i geçen “batar” ve kaybeder.
        <h4>Kart değerleri</h4><ul><li>2–10: üzerindeki sayı</li><li>J, Q, K: 10</li><li>As: 1 ya da 11 (elin için hangisi iyiyse). As’ı 11 sayılan el “soft” eldir (ör. A+6 = soft 17).</li></ul>
        <h4>Akış</h4><ul><li>Herkes bahsini koyar (süre dolunca bahis koymayan o eli izler).</li><li>Herkese 2 açık kart, kurpiyere 1 açık + 1 kapalı kart dağıtılır.</li><li>Kurpiyer As veya 10 değerli kart gösteriyorsa kapalı kartına bakar. Blackjack’i varsa el hemen biter.</li><li>Oyuncular sırayla (kurpiyerin solundan, yani ekranın sağından başlayarak) oynar.</li><li>Sonra kurpiyer kartını açar ve kurallara göre çeker.</li></ul>
        <h4>Hamleler</h4><ul><li><b>Kart Çek (H):</b> bir kart daha al.</li><li><b>Dur (S):</b> elini bitir.</li><li><b>İkiye Katla (D):</b> ilk iki kartta bahsini ikiye katla, sadece 1 kart alırsın. Bölmeden sonra da yapılabilir.</li><li><b>Böl (P):</b> aynı değerde iki kartın varsa iki ayrı ele böl (ek bahis gerekir). En fazla 4 el. Bölünen As’lara birer kart verilir, As tekrar bölünemez. Bölünmüş elde 21 “blackjack” sayılmaz.</li><li><b>Teslim Ol (R):</b> ilk iki kartta, kurpiyer blackjack kontrolünden sonra: bahsin yarısı geri verilir.</li></ul>
        <h4>Kurpiyer (bot)</h4><ul><li>16 ve altında mutlaka çeker, 17 ve üstünde durur.</li><li>Soft 17: masa ayarına göre durur (S17, varsayılan) veya çeker (H17).</li><li>Kurpiyerin karar verme hakkı yoktur; tamamen bu kurallara göre oynar, kimseyi kayırmaz.</li></ul>
        <h4>Ödemeler</h4><ul><li>Kazanma: 1:1 • Blackjack (ilk iki kartta 21): 3:2 • Beraberlik: bahis iade</li><li>Sigorta: kurpiyer As gösterince bahsinin yarısı kadar; kurpiyerde blackjack varsa 2:1 öder. Blackjack’in varken sigorta = “eşit para”.</li></ul>
        <h4>Adil deste</h4><ul><li>Seçilen sayıda standart 52’lik deste kullanılır; her karttan tam deste sayısı kadar vardır, fazlası asla olmaz.</li><li>Karıştırma sunucuda kriptografik rastgelelikle (Fisher–Yates) yapılır, karıştırmadan sonra 1 kart yakılır.</li><li>Destenin %75’i dağıtılınca (kesme kartı) yeni el başlamadan önce deste yeniden karıştırılır.</li><li>Kurpiyerin kapalı kartı açılana kadar oyunculara hiç gönderilmez, kimse göremez.</li></ul>
        <h4>Çip</h4>Çipler tamamen sanaldır, gerçek para yoktur. Ana menüden istediğin kadar ekleyebilirsin; ama bir masadayken çip eklenemez.
      </div>`,
    });
  }

  // ------------------------------------------------------------ ayarlar
  displayStateText(d) {
    if (!d) return '';
    return `Şu an: ${d.mode === 'fullscreen' ? 'Tam ekran' : 'Pencereli'} • ${d.actualWidth || d.width}×${d.actualHeight || d.height}`;
  }

  async openSettings(tab = 'profil') {
    const m = this.modal({ title: '⚙️ Ayarlar', cls: 'wide', body: `<div class="stabs"></div><div data-tab-body></div>` });
    const tabs = [
      ['profil', '👤 Profil'],
      ['goruntu', '🖥️ Görüntü'],
      ['tema', '🎨 Tema'],
      ['ses', '🔊 Ses'],
      ['baglanti', '🌐 Bağlantı / Sunucu'],
    ];
    if (desktop && desktop.getUpdateState) tabs.push(['guncelleme', this.updateState && ['available', 'downloaded'].includes(this.updateState.status) ? '⬆️ Güncelleme •' : '⬆️ Güncelleme']);
    const renderTabs = () => {
      m.$('.stabs').innerHTML = tabs.map(([k, l]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('');
      m.$$('.stabs button').forEach(
        (b) =>
          (b.onclick = () => {
            tab = b.dataset.t;
            renderTabs();
          })
      );
      const body = m.$('[data-tab-body]');
      this['settings_' + tab](body, m);
    };
    renderTabs();
  }

  settings_profil(body) {
    body.innerHTML = `
      <div class="field"><label>Takma ad (istediğin zaman değiştirebilirsin, masadayken de)</label>
        <div class="row" style="margin:0"><input class="input" style="flex:1" data-nick maxlength="20" value="${esc(this.settings.nickname)}"><button class="btn gold" data-save>Kaydet</button></div></div>
      <div class="field"><label>Arkadaş kodun</label><div class="copy-box"><input class="input" readonly value="${esc(this.me.code || '-')}"><button class="btn sm" data-copy>📋 Kopyala</button></div>
      <div class="hint">Hesap yok: kimliğin bu bilgisayarda saklanan gizli bir anahtardır. Çiplerin ve arkadaşların bağlandığın sunucuda tutulur.</div></div>`;
    const save = async () => {
      const n = body.querySelector('[data-nick]').value.trim();
      if (n.length < 2) return this.toast('Takma ad en az 2 karakter olmalı', 'error');
      this.settings.nickname = n.slice(0, 20);
      this.net.nickname = this.settings.nickname;
      this.saveSettings();
      if (this.net.status === 'online') {
        const r = await this.net.call('nickname', n);
        if (!r.ok) return this.toast(r.error, 'error');
      }
      this.toast('Takma ad güncellendi', 'ok');
    };
    body.querySelector('[data-save]').onclick = save;
    body.querySelector('[data-nick]').addEventListener('keydown', (e) => e.key === 'Enter' && save());
    body.querySelector('[data-copy]').onclick = () => this.copy(this.me.code);
  }

  async settings_goruntu(body) {
    const d = this.settings.display;
    let info = null;
    if (desktop) info = await desktop.getDisplayInfo();
    const maxW = info ? info.screen.width : window.screen.width;
    const maxH = info ? info.screen.height : window.screen.height;
    const list = RESOLUTIONS.filter(([w, h]) => w <= maxW && h <= maxH);
    if (!list.some(([w, h]) => w === maxW && h === maxH)) list.push([maxW, maxH]);
    const curRes = `${d.width}x${d.height}`;
    if (!list.some(([w, h]) => `${w}x${h}` === curRes)) list.unshift([d.width, d.height]);
    body.innerHTML = `
      <div class="field"><label>Ekran modu</label><div class="seg" data-mode>
        <button data-v="windowed" class="${d.mode === 'windowed' ? 'on' : ''}">🗗 Pencereli</button>
        <button data-v="fullscreen" class="${d.mode === 'fullscreen' ? 'on' : ''}">⛶ Tam Ekran</button></div>
        <div class="hint">Kısayol: F11 ile tam ekran / pencereli arasında geçiş yapabilirsin.</div></div>
      <div class="field"><label>Çözünürlük (pencere boyutu)</label>
        <select class="input" data-res style="width:360px">${list.map(([w, h]) => `<option value="${w}x${h}" ${`${w}x${h}` === curRes ? 'selected' : ''}>${w} × ${h}${w === maxW && h === maxH ? ' (ekranın)' : ''}</option>`).join('')}</select>
        <div class="hint">Ekranın: ${maxW}×${maxH}. Tam ekranda oyun ekranının tamamını kullanır; seçtiğin çözünürlük pencereli modda pencere boyutu olur. Oyun her çözünürlükte oranını koruyarak ölçeklenir.</div></div>
      <div class="row"><button class="btn gold" data-apply>Uygula</button><span class="muted" id="set-display-state">${esc(this.displayStateText(info ? info.current : null))}</span></div>
      ${desktop ? '' : '<div class="hint" style="margin-top:14px">Tarayıcıda çalışıyorsun: çözünürlük pencere boyutuna göre ayarlanır.</div>'}`;
    const seg = body.querySelector('[data-mode]');
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    });
    body.querySelector('[data-apply]').onclick = async () => {
      const mode = seg.querySelector('.on').dataset.v;
      const [w, h] = body.querySelector('[data-res]').value.split('x').map(Number);
      this.settings.display = { mode, width: w, height: h };
      this.saveSettings();
      if (desktop) {
        const res = await desktop.setDisplay(this.settings.display);
        const el = body.querySelector('#set-display-state');
        if (el) el.textContent = this.displayStateText(res);
      } else if (mode === 'fullscreen') document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
      else if (document.fullscreenElement) document.exitFullscreen();
      setTimeout(() => this.fitStage(), 300);
    };
  }

  settings_tema(body) {
    const t = this.settings.theme;
    const opts = {
      felt: [['green', 'Klasik Yeşil', '#1d7a45'], ['blue', 'Gece Mavisi', '#1f5fa8'], ['red', 'Bordo', '#9e2130'], ['purple', 'Mor', '#6b2fa8'], ['black', 'Siyah & Altın', '#222'], ['teal', 'Turkuaz', '#13897f']],
      rail: [['wood', 'Ahşap', '#6b3a1c'], ['leather', 'Siyah Deri', '#1b1b1b'], ['gold', 'Altın', '#b8862b'], ['white', 'Beyaz', '#d9d4c7']],
      back: [['red', 'Kırmızı', 'repeating-linear-gradient(45deg,#b0102a 0 8px,#8a0b20 8px 16px)'], ['blue', 'Mavi', 'repeating-linear-gradient(45deg,#1d4fb8 0 8px,#153a8a 8px 16px)'], ['black', 'Siyah Altın', '#181818'], ['green', 'Yeşil', '#155e35'], ['purple', 'Mor Işıltı', 'conic-gradient(#5b21b6,#9333ea,#c026d3,#5b21b6)'], ['neon', 'Neon', 'linear-gradient(135deg,#00ffe0,#ff00c8)']],
      face: [['classic', 'Klasik', '#fff'], ['fourcolor', '4 Renk', 'linear-gradient(90deg,#111 25%,#c8102e 25% 50%,#1f5fd6 50% 75%,#138a3c 75%)'], ['large', 'Büyük Rakam', '#fff'], ['dark', 'Karanlık', '#222'], ['retro', 'Retro', '#efdfb4']],
    };
    const titles = { felt: 'Masa (çuha) rengi', rail: 'Masa kenarı', back: 'Kart arkası', face: 'Kart yüzü' };
    body.innerHTML = `<div class="theme-preview">${cardHTML({ r: 'A', s: 'S' })}${cardHTML({ r: 'K', s: 'H' })}${cardHTML({ r: '10', s: 'D' })}${cardHTML({ r: '7', s: 'C' })}${cardHTML({ hidden: true })}</div>
      <div class="hint" style="margin:-8px 0 14px">Tema sadece senin ekranında değişir. Diğer oyuncular kendi seçtikleri temayı görür.</div>
      ${Object.keys(opts)
        .map(
          (k) =>
            `<div class="field"><label>${titles[k]}</label><div class="theme-opts">${opts[k]
              .map(([v, l, c]) => `<div class="theme-opt ${t[k] === v ? 'on' : ''}" data-k="${k}" data-v="${v}"><div class="sw" style="background:${c}"></div>${l}</div>`)
              .join('')}</div></div>`
        )
        .join('')}`;
    body.querySelectorAll('.theme-opt').forEach(
      (o) =>
        (o.onclick = () => {
          t[o.dataset.k] = o.dataset.v;
          this.applyTheme();
          this.saveSettings();
          body.querySelectorAll(`.theme-opt[data-k=${o.dataset.k}]`).forEach((x) => x.classList.toggle('on', x === o));
        })
    );
  }

  async settings_guncelleme(body) {
    const render = (st) => {
      if (!body.isConnected) return;
      st = st || {};
      const busy = ['checking', 'downloading', 'installing'].includes(st.status);
      const canInstall = ['available', 'downloaded'].includes(st.status) || (st.status === 'error' && st.latest && st.latest !== st.current);
      const msg = {
        idle: 'Henüz kontrol edilmedi.',
        checking: '🔎 Yeni sürüm kontrol ediliyor…',
        latest: '✅ Oyunun en son sürümü kurulu.',
        available: `🆕 Yeni sürüm var: <b>v${esc(st.latest || '')}</b>`,
        downloading: `⬇️ İndiriliyor… <b>%${st.percent || 0}</b>`,
        downloaded: `🆕 v${esc(st.latest || '')} indirildi, kurulmaya hazır.`,
        installing: '🔄 Oyun kapanıp güncelleniyor, birazdan kendiliğinden açılacak…',
        unavailable: esc(st.message || 'Güncelleme kullanılamıyor.'),
        error: `⚠️ ${esc(st.error || 'Güncelleme hatası')}`,
      }[st.status || 'idle'];
      body.innerHTML = `
        <div class="section-title" style="margin-top:0">Oyun sürümü</div>
        <div class="host-status">Kurulu sürüm: <b>v${esc(st.current || '?')}</b></div>
        <div class="host-status" style="margin-top:10px">${msg}</div>
        ${st.status === 'downloading' ? `<div style="margin-top:10px;height:10px;background:rgba(255,255,255,.1);border-radius:6px;overflow:hidden"><div style="height:100%;width:${st.percent || 0}%;background:var(--gold)"></div></div>` : ''}
        ${st.notes && canInstall ? `<div class="hint" style="margin-top:10px;white-space:pre-wrap;max-height:160px;overflow:auto">${esc(st.notes)}</div>` : ''}
        <div class="row" style="margin-top:16px">
          ${canInstall ? `<button class="btn gold" data-upd-install ${busy ? 'disabled' : ''}>⬆️ Güncelle (oyun kapanıp yeniden açılır)</button>` : ''}
          <button class="btn" data-upd-check ${busy || st.status === 'unavailable' ? 'disabled' : ''}>🔄 Güncellemeleri kontrol et</button>
        </div>
        <div class="hint" style="margin-top:12px">Güncelleme sırasında masadaysan masadan çıkarsın; çiplerin sunucuda kalır.</div>`;
      const c = body.querySelector('[data-upd-check]');
      if (c) c.onclick = () => desktop.checkUpdate();
      const i = body.querySelector('[data-upd-install]');
      if (i)
        i.onclick = async () => {
          if (this.room && !confirm('Oyun kapanıp güncellenecek, masadan çıkacaksın. Devam?')) return;
          if (this.room) await this.net.call('room:leave', {}).catch(() => {});
          desktop.installUpdate();
        };
    };
    this.renderUpdate = render;
    render(await desktop.getUpdateState());
    if (!this.updateState || ['idle', 'latest', 'error'].includes(this.updateState.status)) desktop.checkUpdate();
  }

  settings_ses(body) {
    const a = this.settings.audio;
    body.innerHTML = `
      <div class="field"><label>Müzik sesi (sadece sende): <b data-mv>${a.music}%</b></label><input type="range" min="0" max="100" value="${a.music}" data-music>
        <label style="margin-top:8px"><input type="checkbox" data-mute ${a.musicMuted ? 'checked' : ''}> Müziği kapat</label></div>
      <div class="field"><label>Efekt sesleri (kart, çip): <b data-sv>${a.sfx}%</b></label><input type="range" min="0" max="100" value="${a.sfx}" data-sfx></div>
      <div class="hint">Masada çalan müziği DJ seçer, ama ses seviyesini herkes kendi bilgisayarında ayarlar. Oyunu kapattığında hiçbir ses arkada çalmaya devam etmez.</div>`;
    body.querySelector('[data-music]').oninput = (e) => {
      a.music = Number(e.target.value);
      body.querySelector('[data-mv]').textContent = a.music + '%';
      this.music.applyVolume();
      this.saveSettings();
    };
    body.querySelector('[data-mute]').onchange = (e) => {
      a.musicMuted = e.target.checked;
      this.music.applyVolume();
      this.saveSettings();
    };
    body.querySelector('[data-sfx]').oninput = (e) => {
      a.sfx = Number(e.target.value);
      body.querySelector('[data-sv]').textContent = a.sfx + '%';
      setSfxVolume(a.sfx);
      this.saveSettings();
    };
    body.querySelector('[data-sfx]').onchange = () => sfx.chip();
  }

  async settings_baglanti(body, m) {
    const s = this.settings;
    const h = s.host;
    const hostInfo = desktop ? await desktop.getHostInfo() : null;
    const recent = (s.recentServers || []).filter((u) => u !== s.serverUrl);
    const mode = s.serverMode === 'custom' && s.serverUrl ? 'custom' : s.serverMode === 'online' && ONLINE_SERVER ? 'online' : 'local';
    body.innerHTML = `
      <div class="section-title" style="margin-top:0">1) Hangi sunucuda oynuyorsun?</div>
      <div class="field"><div class="seg" data-srv>
        ${ONLINE_SERVER ? `<button data-v="online" class="${mode === 'online' ? 'on' : ''}">🌍 Online (herkes)</button>` : ''}
        <button data-v="local" class="${mode === 'local' ? 'on' : ''}">💻 Bu bilgisayar</button>
        <button data-v="custom" class="${mode === 'custom' ? 'on' : ''}">🔗 Özel adres</button></div>
        <div class="hint">${ONLINE_SERVER ? 'Online modda oyunu açan herkes aynı sunucuya otomatik bağlanır, birbirinin masasını listede görür. Hiçbir ayar gerekmez.' : 'Ortak online sunucu bu sürümde ayarlı değil.'}</div></div>
      <div class="field ${mode === 'custom' ? '' : 'hidden'}" data-remote>
        <label>Sunucu adresi</label>
        <div class="row" style="margin:0"><input class="input" style="flex:1" data-url placeholder="ör. 85.105.12.34:3000" value="${esc(s.serverUrl)}"><button class="btn gold" data-connect>Bağlan</button></div>
        ${recent.length ? `<div class="hint">Son kullanılanlar: ${recent.map((u) => `<a href="#" data-recent="${esc(u)}" style="color:var(--gold);margin-right:10px">${esc(u)}</a>`).join('')}</div>` : ''}
      </div>
      <div class="host-status" style="margin-bottom:10px">Durum: <b>${this.net.status === 'online' ? '🟢 Bağlı' : this.net.status === 'connecting' ? '🟡 Bağlanıyor' : '🔴 Bağlı değil'}</b> — ${esc(this.serverLabel())}</div>
      ${
        desktop
          ? `<div class="section-title">2) Gelişmiş: sunucuyu kendi bilgisayarımda açayım</div>
      <div class="field"><label><input type="checkbox" data-host ${h.enabled ? 'checked' : ''}> Sunucumu arkadaşlarıma aç (internet + yerel ağ)</label>
        <div class="hint">Online sunucu varken buna gerek yok. Açarsan arkadaşların "Özel adres" ile aşağıdaki adrese bağlanır.</div></div>
      <div class="grid2">
        <div class="field"><label>Port</label><input class="input" type="number" data-port value="${h.port}" min="1024" max="65535"></div>
        <div class="field"><label>&nbsp;</label><label><input type="checkbox" data-upnp ${h.upnp ? 'checked' : ''}> Modemde portu otomatik aç (UPnP)</label></div>
        <div class="field"><label>GIPHY API anahtarı (bu bilgisayardaki sunucu için)</label><input class="input" data-giphy value="${esc(h.giphyKey)}" placeholder="developers.giphy.com’dan ücretsiz"></div>
        <div class="field"><label>YouTube Data API anahtarı (isteğe bağlı)</label><input class="input" data-yt value="${esc(h.youtubeKey)}" placeholder="Boş bırakırsan link yapıştırarak çalışır"></div>
      </div>
      <div class="row"><button class="btn gold" data-apply-host>Kaydet ve sunucuyu yeniden başlat</button></div>
      <div class="host-status" style="margin-top:14px" data-host-status>${this.hostStatusHTML(hostInfo)}</div>`
          : ''
      }`;
    const seg = body.querySelector('[data-srv]');
    seg.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.v;
      if (v === 'custom') {
        seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
        body.querySelector('[data-remote]').classList.remove('hidden');
        return;
      }
      if (v === mode) return;
      if (await this.switchServer(v)) m.close();
    });
    const doConnect = async (raw) => {
      let u = String(raw || '').trim();
      if (!u) return this.toast('Adres yaz', 'error');
      if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
      try {
        u = new URL(u).origin;
      } catch {
        return this.toast('Adres geçersiz', 'error');
      }
      if (await this.switchServer('custom', u)) {
        m.close();
        this.toast(`${u} adresine bağlanılıyor…`);
      }
    };
    if (desktop) {
      body.querySelectorAll('[data-copyaddr]').forEach((b) => (b.onclick = () => this.copy(b.dataset.copyaddr, 'Adres kopyalandı, arkadaşına gönder')));
      body.querySelector('[data-apply-host]').onclick = async () => {
        h.enabled = body.querySelector('[data-host]').checked;
        h.port = Math.min(65535, Math.max(1024, Number(body.querySelector('[data-port]').value) || 3000));
        h.upnp = body.querySelector('[data-upnp]').checked;
        h.giphyKey = body.querySelector('[data-giphy]').value.trim();
        h.youtubeKey = body.querySelector('[data-yt]').value.trim();
        await saveSettings(this.settings);
        if (this.room && !this.effectiveUrl() && !confirm('Sunucu yeniden başlatılacak, bu bilgisayardaki masalar kapanacak (bahisler iade edilir). Devam?')) return;
        body.querySelector('[data-host-status]').innerHTML = 'Sunucu yeniden başlatılıyor…';
        await desktop.applyHost(h); // pencere yeniden yüklenir
      };
    }
  }

  hostStatusHTML(info) {
    if (!info) return '';
    if (!info.enabled) return `Sunucun şu an sadece bu bilgisayara açık (tek başına oynamak ve kendi masaların için).`;
    const lines = [];
    const share = info.publicIp ? `${info.publicIp}:${info.port}` : null;
    lines.push(`🟢 Sunucun açık — port <b>${info.port}</b>`);
    if (share) lines.push(`🌍 İnternetten bağlanma adresi: <b style="color:var(--gold)">${share}</b> <button class="btn sm" data-copyaddr="${share}">📋 Kopyala</button>`);
    if (info.localIps && info.localIps.length) lines.push(`🏠 Aynı evdeki / ağdaki arkadaşlar için: ${info.localIps.map((ip) => `<b>${ip}:${info.port}</b> <button class="btn sm" data-copyaddr="${ip}:${info.port}">📋</button>`).join(' ')}`);
    if (info.upnp) {
      lines.push(
        info.upnp.ok
          ? `✅ Modemde port otomatik açıldı (UPnP)${info.upnp.externalIp && info.publicIp && info.upnp.externalIp !== info.publicIp ? ` — ⚠️ Modemin dış IP’si (${info.upnp.externalIp}) gerçek IP’nden farklı: operatörün CGNAT kullanıyor olabilir, aşağıdaki çözüme bak.` : ''}`
          : `⚠️ Port otomatik açılamadı: ${esc(info.upnp.error || '')}. Modem arayüzünden TCP ${info.port} portunu bu bilgisayara yönlendir veya aşağıdaki kolay yolu kullan.`
      );
    }
    lines.push(`<span class="muted small">Arkadaşın bağlanamıyorsa en kolay yol: herkes ücretsiz <b>Radmin VPN</b> veya <b>ZeroTier</b> kurup aynı ağa girsin, sonra arkadaşların senin VPN IP’ni (ör. 26.x.x.x:${info.port}) yazsın. Windows güvenlik duvarı izin sorarsa “İzin ver” de.</span>`);
    return lines.join('<br>');
  }
}

const app = new App();
window.__app = app;
app.init();
