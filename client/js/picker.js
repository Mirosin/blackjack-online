// Emoji / GIF / Sticker / Koleksiyonum seçicisi (masa sohbeti ve özel mesajlar için ortak)
import { EMOJI, TEXT_STICKERS } from './emoji.js';
import { esc } from './cards.js';

export class Picker {
  constructor(app) {
    this.app = app;
    this.el = document.getElementById('picker');
    this.target = null;
    this.tab = 'emoji';
    this.cache = {};
    this.uploaded = new Map(); // dataUrl hash -> server url
    document.addEventListener('mousedown', (e) => {
      if (this.el.classList.contains('hidden')) return;
      if (this.el.contains(e.target) || (this.anchor && this.anchor.contains(e.target))) return;
      this.close();
    });
  }

  // target: { insert(text), send(msg) }
  toggle(anchor, target) {
    if (!this.el.classList.contains('hidden') && this.anchor === anchor) return this.close();
    this.anchor = anchor;
    this.target = target;
    const r = this.app.stageRect(anchor);
    const w = 560;
    const h = 520;
    let left = Math.min(1920 - w - 10, Math.max(10, r.left));
    let top = r.top - h - 10;
    if (top < 10) top = r.bottom + 10;
    this.el.style.left = left + 'px';
    this.el.style.top = top + 'px';
    this.el.classList.remove('hidden');
    this.render();
  }

  close() {
    this.el.classList.add('hidden');
    this.anchor = null;
  }

  render() {
    const tabs = [
      ['emoji', '😀 Emoji'],
      ['gif', 'GIF'],
      ['sticker', 'Sticker'],
      ['mine', '★ Koleksiyonum'],
    ];
    this.el.innerHTML = `
      <div class="tabs">${tabs.map(([k, l]) => `<div class="tab ${this.tab === k ? 'on' : ''}" data-tab="${k}">${l}</div>`).join('')}</div>
      <div class="pwrap" style="display:flex;flex-direction:column;flex:1;min-height:0"></div>`;
    this.el.querySelectorAll('.tab').forEach((t) =>
      t.addEventListener('click', () => {
        this.tab = t.dataset.tab;
        this.render();
      })
    );
    const wrap = this.el.querySelector('.pwrap');
    if (this.tab === 'emoji') this.renderEmoji(wrap);
    else if (this.tab === 'gif') this.renderSearch(wrap, 'gifs');
    else if (this.tab === 'sticker') this.renderStickers(wrap);
    else this.renderMine(wrap);
  }

  renderEmoji(wrap) {
    let html = '<div class="pbody"><div class="emoji-grid">';
    for (const [cat, list] of Object.entries(EMOJI)) {
      html += `<div class="emoji-cat">${cat}</div>`;
      for (const e of list.split(' ')) html += `<button data-e="${e}">${e}</button>`;
    }
    html += '</div></div>';
    wrap.innerHTML = html;
    wrap.querySelectorAll('[data-e]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        if (ev.shiftKey) this.target.send({ kind: 'sticker', text: b.dataset.e });
        else this.target.insert(b.dataset.e);
      })
    );
    wrap.insertAdjacentHTML('beforeend', '<div class="pnote" style="padding:6px 10px">İpucu: Shift + tıkla = emojiyi büyük sticker olarak gönder</div>');
  }

  mediaGrid(items, { star = true } = {}) {
    return `<div class="media-grid">${items
      .map(
        (it, i) =>
          `<div class="mitem" data-i="${i}"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(it.preview || it.url)}">${star ? `<button class="star" data-star="${i}" title="Koleksiyona ekle">★</button>` : ''}</div>`
      )
      .join('')}</div>`;
  }

  bindMedia(wrap, items, kind) {
    wrap.querySelectorAll('.mitem').forEach((m) =>
      m.addEventListener('click', (e) => {
        if (e.target.dataset.star != null) return;
        const it = items[Number(m.dataset.i)];
        this.target.send({ kind, url: it.url });
        this.close();
      })
    );
    wrap.querySelectorAll('[data-star]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const it = items[Number(b.dataset.star)];
        this.app.addToCollection({ kind, url: it.url });
      })
    );
  }

  renderSearch(wrap, type, extraTop = '') {
    const kind = type === 'stickers' ? 'sticker' : 'gif';
    const key = type + ':' + (this.cache[type + ':q'] || '');
    wrap.innerHTML = `${extraTop}<div class="psearch"><input class="input" placeholder="${type === 'gifs' ? 'GIF ara' : 'Sticker ara'} (ör. kazandım, üzgün, para)" value="${esc(this.cache[type + ':q'] || '')}"><button class="btn sm">Ara</button></div><div class="pbody pres"><div class="pnote">Yükleniyor…</div></div>`;
    const input = wrap.querySelector('.psearch input');
    const body = wrap.querySelector('.pres');
    const run = async () => {
      const q = input.value.trim();
      this.cache[type + ':q'] = q;
      const ck = type + ':' + q;
      let res = this.cache[ck];
      if (!res) {
        body.innerHTML = '<div class="pnote">Aranıyor…</div>';
        res = await this.app.net.call('gif:search', { q, type });
        if (res && res.ok) this.cache[ck] = res;
      }
      if (!res || !res.ok) {
        body.innerHTML = `<div class="pnote">${esc((res && res.error) || 'Arama yapılamadı')}</div>`;
        return;
      }
      if (!res.items.length) {
        body.innerHTML = '<div class="pnote">Sonuç yok</div>';
        return;
      }
      body.innerHTML = this.mediaGrid(res.items);
      this.bindMedia(body, res.items, kind);
    };
    wrap.querySelector('.psearch button').addEventListener('click', run);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') run();
      e.stopPropagation();
    });
    if (this.cache[key]) run();
    else run();
    setTimeout(() => input.focus(), 30);
  }

  renderStickers(wrap) {
    const builtIn = `<div class="pbody" style="flex:none;max-height:190px"><div class="sticker-grid">${TEXT_STICKERS.map(
      (t) => `<div class="sticker-text ${/^\p{Extended_Pictographic}+$/u.test(t) ? 'emoji-only' : ''}" data-st="${esc(t)}">${esc(t)}</div>`
    ).join('')}</div></div>`;
    this.renderSearch(wrap, 'stickers', builtIn);
    wrap.querySelectorAll('[data-st]').forEach((s) =>
      s.addEventListener('click', () => {
        this.target.send({ kind: 'sticker', text: s.dataset.st });
        this.close();
      })
    );
  }

  renderMine(wrap) {
    const col = this.app.settings.collection;
    wrap.innerHTML = `
      <div class="psearch"><input class="input" id="pk-url" placeholder="GIF / sticker linki yapıştır (https://…)"><button class="btn sm" id="pk-add-url">Ekle</button></div>
      <div class="psearch" style="padding-bottom:6px">
        <select class="input" id="pk-kind" style="flex:none"><option value="gif">GIF olarak</option><option value="sticker">Sticker olarak</option></select>
        <button class="btn sm" id="pk-file">📁 Bilgisayardan ekle</button>
        <input type="file" id="pk-file-input" accept="image/gif,image/png,image/jpeg,image/webp" class="hidden">
      </div>
      <div class="pbody">${col.length ? '' : '<div class="pnote">Koleksiyonun boş. Link yapıştırarak ya da bilgisayarından GIF / PNG / WEBP seçerek ekleyebilirsin. Sohbette gördüğün GIF’lerin yanındaki ★ ile de ekleyebilirsin.</div>'}
        <div class="media-grid">${col
          .map(
            (c, i) =>
              `<div class="mitem" data-i="${i}"><img loading="lazy" referrerpolicy="no-referrer" src="${esc(c.dataUrl || this.app.net.abs(c.url))}"><button class="del" data-del="${i}" title="Sil">✕</button></div>`
          )
          .join('')}</div></div>`;
    const urlIn = wrap.querySelector('#pk-url');
    urlIn.addEventListener('keydown', (e) => e.stopPropagation());
    wrap.querySelector('#pk-add-url').addEventListener('click', () => {
      const u = urlIn.value.trim();
      if (!/^https:\/\/\S+$/i.test(u)) return this.app.toast('Link https:// ile başlamalı', 'error');
      this.app.addToCollection({ kind: wrap.querySelector('#pk-kind').value, url: u });
      this.render();
    });
    const fileIn = wrap.querySelector('#pk-file-input');
    wrap.querySelector('#pk-file').addEventListener('click', () => fileIn.click());
    fileIn.addEventListener('change', () => {
      const f = fileIn.files[0];
      if (!f) return;
      if (f.size > 4 * 1024 * 1024) return this.app.toast('Dosya en fazla 4 MB olabilir', 'error');
      const reader = new FileReader();
      reader.onload = () => {
        this.app.addToCollection({ kind: wrap.querySelector('#pk-kind').value, dataUrl: reader.result });
        this.render();
      };
      reader.readAsDataURL(f);
    });
    wrap.querySelectorAll('.mitem').forEach((m) =>
      m.addEventListener('click', async (e) => {
        if (e.target.dataset.del != null) return;
        const it = col[Number(m.dataset.i)];
        const url = await this.resolveUrl(it);
        if (!url) return;
        this.target.send({ kind: it.kind, url });
        this.close();
      })
    );
    wrap.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        col.splice(Number(b.dataset.del), 1);
        this.app.saveSettings();
        this.render();
      })
    );
  }

  // Bilgisayardan eklenen dosyayı sunucuya bir kez yükler, linkini döner
  async resolveUrl(it) {
    if (it.url) return it.url;
    const cacheKey = this.app.net.baseUrl + '|' + it.id;
    if (this.uploaded.has(cacheKey)) return this.uploaded.get(cacheKey);
    const bytes = await (await fetch(it.dataUrl)).arrayBuffer();
    const res = await this.app.net.call('upload', { bytes });
    if (!res || !res.ok) {
      this.app.toast((res && res.error) || 'Yüklenemedi', 'error');
      return null;
    }
    this.uploaded.set(cacheKey, res.url);
    return res.url;
  }
}
