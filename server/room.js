'use strict';
// Masa: oyuncular, koltuklar, tur akışı, zamanlayıcılar ve çip hareketleri.
const crypto = require('crypto');
const { Shoe } = require('./game/cards');
const { Round, DEFAULT_RULES } = require('./game/round');
const { Music } = require('./music');

const MAX_SEATS = 7;
const DEFAULT_TIMING = Object.freeze({
  betMs: 20000,
  insuranceMs: 12000,
  turnMs: 30000,
  dealerStepMs: 900,
  resultMs: 6000,
  idleBetMs: 30000,
});

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 32);
  return { salt: salt.toString('hex'), hash: hash.toString('hex') };
}

function checkPassword(pw, stored) {
  if (!stored) return true;
  const hash = crypto.scryptSync(String(pw || ''), Buffer.from(stored.salt, 'hex'), 32);
  return crypto.timingSafeEqual(hash, Buffer.from(stored.hash, 'hex'));
}

function sanitizeRules(input) {
  const r = { ...DEFAULT_RULES };
  if (!input || typeof input !== 'object') return r;
  if ([1, 2, 4, 6, 8].includes(Number(input.decks))) r.decks = Number(input.decks);
  if (typeof input.hitSoft17 === 'boolean') r.hitSoft17 = input.hitSoft17;
  if (typeof input.surrender === 'boolean') r.surrender = input.surrender;
  const minBet = Math.floor(Number(input.minBet));
  const maxBet = Math.floor(Number(input.maxBet));
  if (Number.isFinite(minBet) && minBet >= 1 && minBet <= 1e9) r.minBet = minBet;
  if (Number.isFinite(maxBet) && maxBet >= r.minBet && maxBet <= 1e12) r.maxBet = maxBet;
  if (r.maxBet < r.minBet) r.maxBet = r.minBet;
  return r;
}

class Room {
  /**
   * hooks: {
   *   chips(pid) -> number, adjust(pid, delta) -> bool,
   *   changed(room), notice(room, text), empty(room), musicChanged(room)
   * }
   */
  constructor({ id, name, hostId, password, rules, solo = false, timing, hooks, rng }) {
    this.id = id;
    this.name = name;
    this.hostId = hostId;
    this.password = password ? hashPassword(password) : null;
    this.rules = sanitizeRules(rules);
    this.solo = solo;
    this.timing = { ...DEFAULT_TIMING, ...(timing || {}) };
    this.hooks = hooks;
    this.createdAt = Date.now();
    this.members = new Map(); // pid -> { pid, seat, joinedAt }
    this.seats = new Array(MAX_SEATS).fill(null);
    this.invited = new Set();
    this.started = false;
    this.phase = 'lobby'; // lobby | betting | insurance | playing | dealer | results
    this.deadline = null;
    this.bets = new Map(); // pid -> amount (dağıtımdan önce)
    this.round = null;
    this.lastResults = null;
    this.timer = null;
    this.justShuffled = false;
    this.handNo = 0;
    this.chat = [];
    this.destroyed = false;
    this.shoe = new Shoe({ decks: this.rules.decks, penetration: this.rules.penetration, rng });
    this.music = new Music(() => hooks.musicChanged && hooks.musicChanged(this));
  }

  get locked() {
    return !!this.password;
  }

  _changed() {
    if (!this.destroyed) this.hooks.changed(this);
  }

  _notice(text) {
    if (!this.destroyed && this.hooks.notice) this.hooks.notice(this, text);
  }

  _clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  _setTimer(ms, fn) {
    this._clearTimer();
    this.deadline = Date.now() + ms;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.destroyed) fn();
    }, ms);
  }

  // Masaya giriş kontrolü (şifre, doluluk)
  canJoin(pid, password) {
    if (this.members.has(pid)) return { ok: true };
    if (this.solo) return { ok: false, error: 'Bu tek kişilik bir masa' };
    if (this._freeSeat() === -1) return { ok: false, error: 'Masa dolu (7/7)' };
    if (this.password && !this.invited.has(pid) && !checkPassword(password, this.password)) {
      return { ok: false, error: 'Şifre yanlış' };
    }
    return { ok: true };
  }

  _seatsHeldByRound() {
    const held = new Set();
    if (this.round) for (const p of this.round.players) held.add(p.seat);
    return held;
  }

  _freeSeat() {
    const held = this._seatsHeldByRound();
    for (let i = 0; i < MAX_SEATS; i++) if (!this.seats[i] && !held.has(i)) return i;
    // Turda kalan ama masadan ayrılmış oyuncunun koltuğu: sahibi geri dönerse ona ait
    return -1;
  }

  addMember(pid) {
    if (this.members.has(pid)) return this.members.get(pid);
    let seat = -1;
    // Tur sürerken ayrılıp geri dönen oyuncu eski koltuğuna oturur
    const rp = this.round && this.round.player(pid);
    if (rp && !this.seats[rp.seat]) seat = rp.seat;
    if (seat === -1) seat = this._freeSeat();
    if (seat === -1) return null;
    const m = { pid, seat, joinedAt: Date.now() };
    this.members.set(pid, m);
    this.seats[seat] = pid;
    this.invited.delete(pid);
    this._changed();
    return m;
  }

  removeMember(pid) {
    const m = this.members.get(pid);
    if (!m) return;
    // Dağıtılmamış bahis iade edilir
    if (this.bets.has(pid)) {
      this.hooks.adjust(pid, this.bets.get(pid));
      this.bets.delete(pid);
    }
    this.members.delete(pid);
    this.seats[m.seat] = null;
    this.music.memberLeft(pid);
    if (this.hostId === pid) {
      const next = [...this.members.values()].sort((a, b) => a.joinedAt - b.joinedAt)[0];
      this.hostId = next ? next.pid : null;
      if (next) this._notice('Masa yöneticisi değişti');
    }
    if (this.members.size === 0) {
      this.destroy();
      this.hooks.empty(this);
      return;
    }
    // Sırası gelen oyuncu ayrıldıysa eli otomatik "dur" olur
    if (this.phase === 'playing' && this.round) {
      const a = this.round.activeHand();
      if (a && a.player.pid === pid) {
        this.round.forceStand(pid);
        this._afterAction();
        return;
      }
    }
    if (this.phase === 'insurance' && this.round) {
      this.round.setInsurance(pid, false);
      if (this.round.allInsuranceDecided()) {
        this._endInsurance();
        return;
      }
    }
    if (this.phase === 'betting') this._maybeEndBettingEarly();
    this._changed();
  }

  start(pid) {
    if (pid !== this.hostId) return { ok: false, error: 'Sadece masa yöneticisi başlatabilir' };
    if (this.started) return { ok: false, error: 'Oyun zaten başladı' };
    this.started = true;
    this._startBetting();
    return { ok: true };
  }

  _startBetting() {
    this.phase = 'betting';
    this.bets.clear();
    this.round = null;
    const ms = this.timing.betMs;
    this._setTimer(ms, () => this._endBetting());
    this._changed();
  }

  placeBet(pid, amount) {
    if (this.phase !== 'betting') return { ok: false, error: 'Şu an bahis alınmıyor' };
    if (!this.members.has(pid)) return { ok: false, error: 'Masada değilsin' };
    amount = Math.floor(Number(amount));
    if (!Number.isFinite(amount) || amount < this.rules.minBet) {
      return { ok: false, error: `En az bahis ${this.rules.minBet}` };
    }
    if (amount > this.rules.maxBet) return { ok: false, error: `En fazla bahis ${this.rules.maxBet}` };
    const prev = this.bets.get(pid) || 0;
    if (prev) this.hooks.adjust(pid, prev);
    if (!this.hooks.adjust(pid, -amount)) {
      if (prev) this.hooks.adjust(pid, -prev);
      return { ok: false, error: 'Yetersiz çip' };
    }
    this.bets.set(pid, amount);
    this._changed();
    this._maybeEndBettingEarly();
    return { ok: true };
  }

  clearBet(pid) {
    if (this.phase !== 'betting') return { ok: false, error: 'Şu an bahis değiştirilemez' };
    const prev = this.bets.get(pid);
    if (!prev) return { ok: true };
    this.hooks.adjust(pid, prev);
    this.bets.delete(pid);
    this._changed();
    return { ok: true };
  }

  _maybeEndBettingEarly() {
    if (this.phase !== 'betting' || this.bets.size === 0) return;
    for (const pid of this.members.keys()) if (!this.bets.has(pid)) return;
    // Herkes bahsini koydu: kısa bir beklemeden sonra dağıt
    this._setTimer(Math.min(1200, this.timing.betMs), () => this._endBetting());
    this._changed();
  }

  _endBetting() {
    if (this.phase !== 'betting') return;
    const bets = [];
    for (const [pid, amount] of this.bets) {
      const m = this.members.get(pid);
      if (m) bets.push({ pid, seat: m.seat, amount });
    }
    if (bets.length === 0) {
      // Kimse bahis koymadı: bahis aşaması tekrar açılır
      this.phase = 'betting';
      this._setTimer(this.timing.idleBetMs, () => this._endBetting());
      this._changed();
      return;
    }
    this.bets.clear();
    this.justShuffled = false;
    this.handNo++;
    this.round = new Round(this.shoe, this.rules, bets);
    this.round.deal();
    if (this.round.phase === 'insurance') {
      this.phase = 'insurance';
      this._setTimer(this.timing.insuranceMs, () => this._endInsurance());
      this._changed();
    } else {
      this._afterPeek();
    }
  }

  insurance(pid, take) {
    if (this.phase !== 'insurance' || !this.round) return { ok: false, error: 'Sigorta zamanı değil' };
    const cost = this.round.insuranceCost(pid);
    const rp = this.round.player(pid);
    if (!rp || rp.insuranceDecided) return { ok: false, error: 'Zaten karar verdin' };
    if (take) {
      if (cost <= 0) return { ok: false, error: 'Sigorta için bahis çok düşük' };
      if (!this.hooks.adjust(pid, -cost)) return { ok: false, error: 'Yetersiz çip' };
    }
    this.round.setInsurance(pid, !!take);
    if (this.round.allInsuranceDecided()) this._endInsurance();
    else this._changed();
    return { ok: true };
  }

  _endInsurance() {
    if (this.phase !== 'insurance' || !this.round) return;
    this.round.finishInsurance();
    this._afterPeek();
  }

  _afterPeek() {
    const r = this.round;
    if (r.phase === 'done') {
      this._notice('Kurpiyerde Blackjack!');
      this._settle();
    } else if (r.phase === 'playing') {
      this.phase = 'playing';
      this._startTurn();
    } else {
      this._dealerPlay();
    }
  }

  _startTurn() {
    const r = this.round;
    // Masadan ayrılmış oyuncuların elleri otomatik "dur"
    let a = r.activeHand();
    while (a && !this.members.has(a.player.pid)) {
      r.forceStand(a.player.pid);
      a = r.activeHand();
    }
    if (!a) {
      this._dealerPlay();
      return;
    }
    this.phase = 'playing';
    this._setTimer(this.timing.turnMs, () => {
      const cur = this.round && this.round.activeHand();
      if (cur) {
        this._notice('Süre doldu, otomatik DUR');
        this.round.forceStand(cur.player.pid);
      }
      this._afterAction();
    });
    this._changed();
  }

  action(pid, action) {
    if (this.phase !== 'playing' || !this.round) return { ok: false, error: 'Şu an hamle yapılamaz' };
    const legal = this.round.legalActions(pid);
    if (!legal.includes(action)) return { ok: false, error: 'Bu hamle şu an yapılamaz' };
    const cost = this.round.actionCost(pid, action);
    if (cost > 0 && !this.hooks.adjust(pid, -cost)) return { ok: false, error: 'Yetersiz çip' };
    const res = this.round.act(pid, action);
    if (!res.ok) {
      if (cost > 0) this.hooks.adjust(pid, cost);
      return res;
    }
    this._afterAction();
    return { ok: true };
  }

  _afterAction() {
    this._clearTimer();
    if (!this.round) return;
    if (this.round.phase === 'playing') this._startTurn();
    else this._dealerPlay();
  }

  _dealerPlay() {
    this.phase = 'dealer';
    this.deadline = null;
    this.round.phase = 'dealer';
    this.round.dealerReveal();
    this._changed();
    const step = () => {
      if (this.destroyed) return;
      if (this.round.dealerStep()) {
        this._changed();
        this.timer = setTimeout(step, this.timing.dealerStepMs);
      } else {
        this._settle();
      }
    };
    this._clearTimer();
    this.timer = setTimeout(step, this.timing.dealerStepMs);
  }

  _settle() {
    const results = this.round.settle();
    for (const res of results) {
      if (res.totalReturn > 0) this.hooks.adjust(res.pid, res.totalReturn);
    }
    this.lastResults = results;
    this.phase = 'results';
    this._setTimer(this.timing.resultMs, () => this._nextRound());
    this._changed();
  }

  _nextRound() {
    if (this.round) this.shoe.collect(this.round.allCards());
    this.round = null;
    // Turda kalan, ayrılmış oyuncuların koltukları artık boş
    if (this.shoe.needsShuffle()) {
      this.shoe.reshuffle();
      this.justShuffled = true;
      this._notice('Kesme kartı geldi, deste yeniden karıştırıldı');
    }
    if (this.members.size === 0) {
      this.destroy();
      this.hooks.empty(this);
      return;
    }
    this._startBetting();
  }

  kick(byPid, targetPid) {
    if (byPid !== this.hostId) return { ok: false, error: 'Sadece masa yöneticisi atabilir' };
    if (byPid === targetPid || !this.members.has(targetPid)) return { ok: false, error: 'Geçersiz oyuncu' };
    this.removeMember(targetPid);
    return { ok: true };
  }

  addChat(msg) {
    this.chat.push(msg);
    if (this.chat.length > 80) this.chat.shift();
  }

  destroy() {
    if (this.destroyed) return;
    // Dağıtılmamış bahisleri iade et
    for (const [pid, amount] of this.bets) this.hooks.adjust(pid, amount);
    this.bets.clear();
    // Tur ortasında kapanırsa: masada kalan bahisler iade edilir (adil kapanış)
    if (this.round && !this.round.settled) {
      for (const p of this.round.players) {
        const back = p.insurance + p.hands.reduce((s, h) => s + h.bet, 0);
        this.hooks.adjust(p.pid, back);
      }
    }
    this._clearTimer();
    this.music.destroy();
    this.destroyed = true;
  }

  summary() {
    return {
      id: this.id,
      name: this.name,
      host: this.hostId,
      players: this.members.size,
      maxPlayers: MAX_SEATS,
      locked: this.locked,
      started: this.started,
      phase: this.phase,
      rules: {
        decks: this.rules.decks,
        hitSoft17: this.rules.hitSoft17,
        surrender: this.rules.surrender,
        minBet: this.rules.minBet,
        maxBet: this.rules.maxBet,
      },
    };
  }

  // describe(pid) -> { nickname, chips }
  state(describe) {
    const seats = this.seats.map((pid, i) => {
      let p = pid;
      if (!p && this.round) {
        const rp = this.round.players.find((x) => x.seat === i);
        if (rp) p = rp.pid;
      }
      if (!p) return null;
      const d = describe(p);
      return {
        seat: i,
        pid: p,
        nickname: d.nickname,
        chips: d.chips,
        present: this.members.has(p),
        isHost: p === this.hostId,
        isDJ: this.music.dj === p,
        bet: this.bets.get(p) || 0,
      };
    });
    return {
      id: this.id,
      name: this.name,
      hostId: this.hostId,
      locked: this.locked,
      solo: this.solo,
      rules: this.rules,
      timing: { betMs: this.timing.betMs, turnMs: this.timing.turnMs, insuranceMs: this.timing.insuranceMs },
      started: this.started,
      phase: this.phase,
      deadline: this.deadline,
      serverNow: Date.now(),
      handNo: this.handNo,
      shoe: {
        remaining: this.shoe.remaining,
        total: this.shoe.total,
        decks: this.shoe.decks,
        justShuffled: this.justShuffled,
      },
      seats,
      round: this.round ? this.round.view() : null,
    };
  }
}

module.exports = { Room, MAX_SEATS, sanitizeRules, hashPassword, checkPassword, DEFAULT_TIMING };
