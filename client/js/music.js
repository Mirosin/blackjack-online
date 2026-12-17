// Masa müziği: DJ'in eklediği YouTube / YouTube Music şarkıları herkeste aynı anda çalar.
// Ses seviyesi herkesin kendi bilgisayarında ayarlanır, kimseyi etkilemez.
import { esc } from './cards.js';

const ST = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

function fmtTime(s) {
  s = Math.max(0, Math.floor(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export class MusicPlayer {
  constructor(app) {
    this.app = app;
    this.state = null;
    this.player = null;
    this.ready = false;
    this.loadedKey = null;
    this.reported = new Set();
    this.active = false;
    this.panel = document.getElementById('music-panel');
    this.searchResults = [];
    this.apiRequested = false;
    setInterval(() => this.tick(), 1000);
  }

  ensureApi() {
    if (this.apiRequested) return;
    this.apiRequested = true;
    window.onYouTubeIframeAPIReady = () => this.create();
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => {
      this.apiRequested = false;
      this.app.toast('YouTube oynatıcısı yüklenemedi (internet bağlantını kontrol et)', 'error');
    };
    document.head.appendChild(s);
  }

  create() {
    // eslint-disable-next-line no-undef
    this.player = new YT.Player('yt-player', {
      width: 256,
      height: 144,
      playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, origin: location.origin },
      events: {
        onReady: () => {
          this.ready = true;
          this.applyVolume();
          this.sync();
        },
        onStateChange: (e) => this.onStateChange(e),
        onError: (e) => this.onError(e),
      },
    });
  }

  setActive(on) {
    this.active = on;
    if (on) this.ensureApi();
    if (!on) {
      this.state = null;
      this.closePanel();
    }
    this.sync();
  }

  setState(st) {
    this.state = st;
    if (st && st.current) this.ensureApi();
    this.sync();
    if (this.isOpen()) this.renderPanel();
    this.app.updateMusicButton();
  }

  expectedPos(cur) {
    if (cur.pausedPos != null) return cur.pausedPos;
    return (this.app.net.now() - cur.startedAt) / 1000;
  }

  applyVolume() {
    if (!this.ready) return;
    const a = this.app.settings.audio;
    if (a.musicMuted || a.music <= 0) this.player.mute();
    else {
      this.player.unMute();
      this.player.setVolume(a.music);
    }
  }

  sync() {
    if (!this.ready || !this.player) return;
    const cur = this.active && this.state && this.state.current;
    if (!cur) {
      if (this.loadedKey) {
        try {
          this.player.stopVideo();
        } catch {
          /* yok */
        }
      }
      this.loadedKey = null;
      return;
    }
    const pos = this.expectedPos(cur);
    if (cur.key !== this.loadedKey) {
      if (pos < 0) {
        // Şarkı birkaç yüz ms sonra herkeste aynı anda başlasın
        clearTimeout(this.startTimer);
        this.startTimer = setTimeout(() => this.sync(), -pos * 1000);
        return;
      }
      this.loadedKey = cur.key;
      this.player.loadVideoById({ videoId: cur.videoId, startSeconds: pos });
      this.applyVolume();
      return;
    }
    const ps = this.player.getPlayerState();
    if (cur.pausedPos != null) {
      if (ps === ST.PLAYING || ps === ST.BUFFERING) this.player.pauseVideo();
      return;
    }
    if (ps === ST.PAUSED || ps === ST.CUED || ps === ST.UNSTARTED) {
      this.player.seekTo(pos, true);
      this.player.playVideo();
    } else if (ps === ST.PLAYING) {
      const drift = Math.abs(this.player.getCurrentTime() - pos);
      if (drift > 2.5) this.player.seekTo(pos, true);
    }
  }

  onStateChange(e) {
    const cur = this.state && this.state.current;
    if (!cur || cur.key !== this.loadedKey) return;
    if (e.data === ST.PLAYING) {
      if (cur.pausedPos != null) this.player.pauseVideo();
      if (!this.reported.has(cur.key)) {
        const d = this.player.getDuration();
        if (d > 0) {
          this.reported.add(cur.key);
          this.app.net.call('music:report', { key: cur.key, duration: d });
        }
      }
    } else if (e.data === ST.ENDED) {
      this.app.net.call('music:report', { key: cur.key, ended: true });
    }
  }

  onError(e) {
    const cur = this.state && this.state.current;
    if (cur) this.app.net.call('music:report', { key: cur.key, error: e.data });
  }

  tick() {
    if (!this.active) return;
    this.sync();
    if (this.isOpen()) this.updateProgress();
  }

  // ---- çalma listesi linkini (API anahtarı olmadan) DJ'in bilgisayarında okur ----
  expandPlaylist(listId) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ids) => {
        if (done) return;
        done = true;
        try {
          probe.destroy();
        } catch {
          /* yok */
        }
        document.getElementById('yt-probe-host').innerHTML = '<div id="yt-probe"></div>';
        resolve(ids);
      };
      // eslint-disable-next-line no-undef
      const probe = new YT.Player('yt-probe', {
        width: 256,
        height: 144,
        playerVars: { autoplay: 0, origin: location.origin },
        events: {
          onReady: () => probe.cuePlaylist({ listType: 'playlist', list: listId }),
          onStateChange: () => {
            const ids = probe.getPlaylist && probe.getPlaylist();
            if (ids && ids.length) finish(ids);
          },
          onError: () => finish([]),
        },
      });
      setTimeout(() => finish((probe.getPlaylist && probe.getPlaylist()) || []), 9000);
    });
  }

  // ---------------- panel ----------------
  isOpen() {
    return !this.panel.classList.contains('hidden');
  }

  togglePanel() {
    if (this.isOpen()) this.closePanel();
    else {
      this.panel.classList.remove('hidden');
      this.ensureApi();
      this.renderPanel();
    }
  }

  closePanel() {
    this.panel.classList.add('hidden');
  }

  amDJ() {
    return this.state && this.state.dj === this.app.me.code;
  }

  updateProgress() {
    const cur = this.state && this.state.current;
    const bar = this.panel.querySelector('.progress > i');
    const tm = this.panel.querySelector('.np-time');
    if (!cur || !bar) return;
    const pos = Math.max(0, this.expectedPos(cur));
    const d = cur.duration || 0;
    bar.style.width = d ? Math.min(100, (pos / d) * 100) + '%' : '0';
    if (tm) tm.textContent = `${fmtTime(pos)} / ${d ? fmtTime(d) : '--:--'}${cur.pausedPos != null ? ' (duraklatıldı)' : ''}`;
  }

  renderPanel() {
    const st = this.state || { dj: null, current: null, queue: [], queueLength: 0 };
    const cur = st.current;
    const dj = this.amDJ();
    const djName = st.dj ? this.app.nickOf(st.dj) : null;
    const a = this.app.settings.audio;
    const feats = this.app.features || {};
    this.panel.innerHTML = `
      <div class="mp-head"><h4>🎵 Masa Müziği</h4><button class="icon-btn" data-x>✕</button></div>
      <div class="mp-body">
        <div class="field">
          <label>Kendi ses seviyen (sadece sende değişir): <b>${a.musicMuted ? 'Kapalı' : a.music + '%'}</b></label>
          <div class="row" style="margin:0"><button class="btn sm" data-mute>${a.musicMuted ? '🔇' : '🔊'}</button><input type="range" min="0" max="100" value="${a.music}" data-vol></div>
        </div>
        ${
          cur
            ? `<div class="np"><img src="https://i.ytimg.com/vi/${esc(cur.videoId)}/mqdefault.jpg" referrerpolicy="no-referrer"><div style="min-width:0;flex:1"><div class="t">${esc(cur.title)}</div><div class="a">${esc(cur.author || '')}</div><div class="a np-time"></div></div></div><div class="progress"><i></i></div>`
            : `<div class="music-note" style="margin-bottom:12px">Şu an çalan bir şey yok.</div>`
        }
        <div class="row" style="margin:4px 0 12px">
          ${st.dj ? `<span class="muted small">DJ: <b>${esc(djName)}</b> 🎧</span>` : '<span class="muted small">Henüz DJ yok</span>'}
          <div class="grow"></div>
          ${dj ? '<button class="btn sm" data-dj="0">DJ’liği bırak</button>' : !st.dj ? '<button class="btn sm gold" data-dj="1">🎧 DJ Ol</button>' : ''}
        </div>
        ${
          dj
            ? `<div class="row" style="margin:0 0 12px">
                <button class="btn sm" data-op="${cur && cur.pausedPos != null ? 'play' : 'pause'}">${cur && cur.pausedPos != null ? '▶ Devam' : '⏸ Duraklat'}</button>
                <button class="btn sm" data-op="skip">⏭ Geç</button>
                <button class="btn sm danger" data-op="stop">⏹ Durdur & listeyi temizle</button>
              </div>
              <div class="field"><label>YouTube / YouTube Music linki (şarkı veya çalma listesi)</label>
                <div class="row" style="margin:0"><input class="input" style="flex:1" data-url placeholder="https://music.youtube.com/watch?v=…  veya  …playlist?list=…"><button class="btn sm gold" data-add>Ekle</button></div>
                <div class="hint">YouTube Music’te şarkı / liste → Paylaş → Bağlantıyı kopyala → buraya yapıştır. Listeler “herkese açık” ya da “liste dışı” olmalı. Müziği sadece DJ’in eklemesi yeterli, diğerlerinin hesap bağlamasına gerek yok.</div>
              </div>
              ${
                feats.ytSearch
                  ? `<div class="field"><div class="row" style="margin:0"><input class="input" style="flex:1" data-q placeholder="Şarkı ara"><button class="btn sm" data-search>Ara</button></div><div data-results></div></div>`
                  : ''
              }`
            : `<div class="music-note">Müziği DJ kontrol eder. DJ’in açtığı şarkı herkeste aynı anda çalar; sen sadece kendi sesini ayarlarsın. Oyunu kapattığında müzik de tamamen durur.</div>`
        }
        <div class="section-title">Sıradakiler (${st.queueLength || 0})</div>
        <div>${(st.queue || [])
          .map(
            (q, i) => `<div class="queue-item"><span class="muted">${i + 1}.</span><span class="qt">${esc(q.title)}</span>${dj ? `<button class="icon-btn" data-rm="${i}">✕</button>` : ''}</div>`
          )
          .join('') || '<div class="music-note">Sıra boş</div>'}</div>
      </div>`;
    const P = this.panel;
    P.querySelector('[data-x]').onclick = () => this.closePanel();
    const vol = P.querySelector('[data-vol]');
    vol.oninput = () => {
      a.music = Number(vol.value);
      a.musicMuted = false;
      this.applyVolume();
      P.querySelector('label b').textContent = a.music + '%';
      this.app.saveSettings();
    };
    P.querySelector('[data-mute]').onclick = () => {
      a.musicMuted = !a.musicMuted;
      this.applyVolume();
      this.app.saveSettings();
      this.renderPanel();
    };
    P.querySelectorAll('[data-dj]').forEach(
      (b) =>
        (b.onclick = async () => {
          const r = await this.app.net.call('music:dj', b.dataset.dj === '1');
          if (!r.ok) this.app.toast(r.error, 'error');
        })
    );
    P.querySelectorAll('[data-op]').forEach(
      (b) =>
        (b.onclick = async () => {
          const r = await this.app.net.call('music:control', { op: b.dataset.op });
          if (!r.ok) this.app.toast(r.error, 'error');
        })
    );
    P.querySelectorAll('[data-rm]').forEach(
      (b) => (b.onclick = () => this.app.net.call('music:control', { op: 'remove', arg: Number(b.dataset.rm) }))
    );
    const urlIn = P.querySelector('[data-url]');
    if (urlIn) {
      urlIn.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') P.querySelector('[data-add]').click();
      });
      P.querySelector('[data-add]').onclick = () => this.addUrl(urlIn.value.trim());
    }
    const qIn = P.querySelector('[data-q]');
    if (qIn) {
      qIn.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') P.querySelector('[data-search]').click();
      });
      P.querySelector('[data-search]').onclick = async () => {
        const r = await this.app.net.call('music:search', qIn.value.trim());
        const box = P.querySelector('[data-results]');
        if (!r.ok) return (box.innerHTML = `<div class="music-note">${esc(r.error)}</div>`);
        this.searchResults = r.items;
        box.innerHTML = r.items
          .map((it, i) => `<div class="queue-item"><span class="qt">${esc(it.title)} <span class="muted">— ${esc(it.author)}</span></span><button class="btn sm" data-pick="${i}">+</button></div>`)
          .join('');
        box.querySelectorAll('[data-pick]').forEach(
          (b) =>
            (b.onclick = async () => {
              const it = this.searchResults[Number(b.dataset.pick)];
              const res = await this.app.net.call('music:add', { videoIds: [it.videoId] });
              if (!res.ok) this.app.toast(res.error, 'error');
              else this.app.toast('Sıraya eklendi', 'ok');
            })
        );
      };
    }
    this.updateProgress();
  }

  async addUrl(url) {
    if (!url) return;
    let wantList = false;
    try {
      const u = new URL(url);
      wantList = !!u.searchParams.get('list') && (!u.searchParams.get('v') || confirm('Bu link bir çalma listesine ait. Tüm listeyi eklemek ister misin? (Hayır = sadece bu şarkı)'));
    } catch {
      /* tek video kimliği olabilir */
    }
    this.app.toast('Ekleniyor…');
    let r = await this.app.net.call('music:add', { url, playlist: wantList });
    if (!r.ok && r.needClientExpand) {
      this.ensureApi();
      if (!window.YT || !window.YT.Player) {
        await new Promise((res) => setTimeout(res, 2500));
      }
      const ids = window.YT && window.YT.Player ? await this.expandPlaylist(r.listId) : [];
      if (!ids.length) return this.app.toast('Çalma listesi okunamadı. Liste gizli olabilir; “herkese açık” ya da “liste dışı” yap.', 'error');
      r = await this.app.net.call('music:add', { videoIds: ids.slice(0, 150) });
    }
    if (!r.ok) return this.app.toast(r.error || 'Eklenemedi', 'error');
    this.app.toast(`${r.added} şarkı sıraya eklendi${r.skipped ? ` (${r.skipped} tanesi gömülü oynatmaya kapalı olduğu için atlandı)` : ''}`, 'ok');
    const inp = this.panel.querySelector('[data-url]');
    if (inp) inp.value = '';
  }
}
