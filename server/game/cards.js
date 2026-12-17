'use strict';
// Kart, el değeri ve "shoe" (dağıtıcı kutu) mantığı.
// Karıştırma kriptografik rastgele sayı ile Fisher–Yates algoritmasıyla yapılır:
// her dizilimin olasılığı eşittir, kimse kayrılmaz.
const crypto = require('crypto');

const SUITS = ['S', 'H', 'D', 'C']; // Maça, Kupa, Karo, Sinek
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function rankValue(r) {
  if (r === 'A') return 11;
  if (r === 'K' || r === 'Q' || r === 'J' || r === '10') return 10;
  return Number(r);
}

// Elin toplamı. As 11 sayılır, 21'i geçerse 1'e düşer. soft = hâlâ 11 sayılan bir as var.
function handTotal(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    total += rankValue(c.r);
    if (c.r === 'A') aces++;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

function secureRandomInt(max) {
  return crypto.randomInt(max);
}

class Shoe {
  constructor({ decks = 6, penetration = 0.75, rng = secureRandomInt } = {}) {
    this.decks = decks;
    this.total = decks * 52;
    this.penetration = penetration;
    this.rng = rng;
    this.cards = []; // dağıtılmayı bekleyen kartlar (sonu = üst)
    this.discards = []; // atılan kartlar
    this.out = 0; // şu an masada olan kart sayısı
    this.shuffleCount = 0;
    const all = [];
    for (let d = 0; d < decks; d++) {
      for (const s of SUITS) for (const r of RANKS) all.push({ r, s, id: `${d}-${s}-${r}` });
    }
    this.cards = all;
    this._shuffleAndBurn();
  }

  _fisherYates(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.rng(i + 1);
      const t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
  }

  _shuffleAndBurn() {
    this._fisherYates(this.cards);
    this.shuffleCount++;
    // Karıştırmadan sonra ilk kart yakılır (casino usulü)
    const burn = this.cards.pop();
    this.discards.push(burn);
  }

  // Tüm kartlar toplandıktan sonra (masada kart yokken) tam karıştırma
  reshuffle() {
    if (this.out !== 0) throw new Error('Masada kart varken tam karıştırma yapılamaz');
    this.cards = this.cards.concat(this.discards);
    this.discards = [];
    if (this.cards.length !== this.total) throw new Error('Deste bütünlüğü bozuldu');
    this._shuffleAndBurn();
  }

  get remaining() {
    return this.cards.length;
  }

  // Kesme kartına ulaşıldı mı? (tur aralarında kontrol edilir)
  needsShuffle() {
    const threshold = Math.round(this.total * (1 - this.penetration));
    return this.cards.length <= threshold;
  }

  draw() {
    if (this.cards.length === 0) {
      // Çok nadir: tur ortasında kart biterse sadece atılan kartlar karıştırılır
      if (this.discards.length === 0) throw new Error('Kart kalmadı');
      this.cards = this.discards;
      this.discards = [];
      this._fisherYates(this.cards);
      this.shuffleCount++;
    }
    const c = this.cards.pop();
    this.out++;
    return { r: c.r, s: c.s, id: c.id };
  }

  collect(cards) {
    for (const c of cards) {
      this.discards.push(c);
      this.out--;
    }
  }

  // Test için: kart sayımı (her karttan tam deste sayısı kadar olmalı)
  audit(inPlay = []) {
    const all = this.cards.concat(this.discards, inPlay);
    const ids = new Set(all.map((c) => c.id));
    return { count: all.length, unique: ids.size, ok: all.length === this.total && ids.size === this.total };
  }
}

module.exports = { SUITS, RANKS, rankValue, handTotal, Shoe, secureRandomInt };
