# Blackjack Online

Arkadaşlarla gerçek para olmadan online blackjack. Electron masaüstü uygulaması + Node.js (socket.io) sunucu.

## Komutlar

```powershell
npm install          # bağımlılıklar
npm start            # oyunu geliştirme modunda aç
npm test             # oyun motoru + sunucu testleri (25 test)
npm run test:window  # pencere testi: tam ekran/pencereli/çözünürlük/F11/YouTube (selftest-result.json yazar)
npm run dist         # dist\BlackjackOnline-Setup.exe kurulum dosyasını üretir
npm run server       # sunucuyu oyundan bağımsız çalıştır (PORT, GIPHY_API_KEY, YOUTUBE_API_KEY, DATA_DIR)
```

## Yapı

- `server/game/cards.js` – deste, kriptografik karıştırma (Fisher–Yates), el değeri
- `server/game/round.js` – tek el: dağıtım, sigorta, peek, hamleler, kurpiyer, ödeme
- `server/room.js` – masa akışı, zamanlayıcılar, çip hareketleri
- `server/music.js` – senkron masa müziği (DJ)
- `server/index.js` – lobi, arkadaşlar, DM, sohbet, GIF arama, yükleme
- `server/upnp.js` – modemde otomatik port açma
- `client/` – arayüz (1920×1080 sahne, her çözünürlükte oranı koruyarak ölçeklenir)
- `electron/` – pencere, ekran modları, gömülü sunucu

Arkadaşlara verilecek kurulum notu: `dist-extra/OKU-BENI.txt`.
