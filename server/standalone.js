'use strict';
// Sunucuyu oyundan bağımsız çalıştırmak için (ör. bir VPS'te veya Render.com'da):
//   PORT=3000 GIPHY_API_KEY=... YOUTUBE_API_KEY=... node server/standalone.js
const { startServer } = require('./index');

const port = Number(process.env.PORT) || 3000;
startServer({ port, host: '0.0.0.0', dataDir: process.env.DATA_DIR || undefined })
  .then((s) => {
    console.log(`Blackjack sunucusu hazır: http://0.0.0.0:${s.port}`);
    const stop = async () => {
      await s.close();
      process.exit(0);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  })
  .catch((e) => {
    console.error('Sunucu başlatılamadı:', e.message);
    process.exit(1);
  });
