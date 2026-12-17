// Ayarlar sadece BU bilgisayarda saklanır (tema, ses, ekran...). Diğer oyuncular etkilenmez.
export const desktop = window.bjDesktop || null;

export const DEFAULTS = {
  token: null,
  nickname: '',
  serverMode: 'online', // online = ortak sunucu, local = bu bilgisayar, custom = özel adres
  serverUrl: '', // özel sunucu adresi
  serverProfiles: {}, // sunucu adresi -> { chips, friends } (sunucu sıfırlanırsa geri yüklemek için)
  recentServers: [],
  display: { mode: 'windowed', width: 1600, height: 900 },
  theme: { felt: 'green', back: 'red', face: 'classic', rail: 'wood' },
  audio: { music: 60, musicMuted: false, sfx: 60 },
  host: { enabled: false, port: 3000, upnp: true, giphyKey: '', tenorKey: '', youtubeKey: '' },
  collection: [], // { id, kind: 'gif'|'sticker', url?, dataUrl? }
  lastBet: 100,
};

function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  if (!over || typeof over !== 'object') return out;
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else if (v !== undefined) out[k] = v;
  }
  return out;
}

export async function loadSettings() {
  let raw = null;
  try {
    raw = desktop ? await desktop.getSettings() : JSON.parse(localStorage.getItem('bj-settings') || 'null');
  } catch {
    raw = null;
  }
  const s = merge(DEFAULTS, raw || {});
  // Eski sürümden geçiş: özel adres girilmişse onu koru
  if (raw && raw.serverMode === undefined) s.serverMode = raw.serverUrl ? 'custom' : 'online';
  if (!s.token) {
    s.token = crypto.randomUUID() + crypto.randomUUID();
    await saveSettings(s);
  }
  return s;
}

let saveTimer = null;
export function saveSettings(s) {
  return new Promise((resolve) => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        if (desktop) await desktop.saveSettings(s);
        else localStorage.setItem('bj-settings', JSON.stringify(s));
      } catch (e) {
        console.error('Ayar kaydedilemedi', e);
      }
      resolve();
    }, 120);
  });
}
