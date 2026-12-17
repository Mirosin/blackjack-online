'use strict';
// Tek bir blackjack eli (tur) — saf oyun mantığı, zamanlayıcı ve çip işlemleri yok.
// Kurallar (varsayılan, masa açılırken değiştirilebilir):
//  - 6 deste, kesme kartı %75'te, karıştırmadan sonra 1 kart yakılır
//  - Blackjack 3:2 öder, sigorta 2:1 öder (kurpiyer As gösterirken, bahsin yarısı)
//  - Kurpiyer As veya 10 değerli kart gösterirse kapalı karta bakar (peek); blackjack varsa el hemen biter
//  - Kurpiyer 17'ye kadar çeker; varsayılan olarak soft 17'de durur (S17), istenirse H17
//  - İlk iki kartta ikiye katlama, bölmeden sonra ikiye katlama (DAS) serbest
//  - Aynı değerdeki iki kart bölünebilir, en fazla 4 el; bölünen Aslara tek kart verilir, As tekrar bölünemez
//  - Bölünmüş elde 21 blackjack sayılmaz
//  - Geç teslim (late surrender): kurpiyer kontrolünden sonra, ilk iki kartta, bahsin yarısı iade
const { rankValue, handTotal } = require('./cards');

const DEFAULT_RULES = Object.freeze({
  decks: 6,
  penetration: 0.75,
  hitSoft17: false,
  blackjackPayout: 1.5,
  doubleAfterSplit: true,
  maxHands: 4,
  resplitAces: false,
  hitSplitAces: false,
  surrender: true,
  insurance: true,
  minBet: 10,
  maxBet: 100000,
});

function isNatural(cards, fromSplit = false) {
  return !fromSplit && cards.length === 2 && handTotal(cards).total === 21;
}

function newHand(bet, extra = {}) {
  return {
    cards: [],
    bet,
    doubled: false,
    done: false,
    busted: false,
    surrendered: false,
    fromSplit: false,
    splitAces: false,
    result: null,
    payout: 0,
    ...extra,
  };
}

class Round {
  // bets: [{ pid, seat, amount }] — koltuk sırasına göre oynanır
  constructor(shoe, rules, bets) {
    this.shoe = shoe;
    this.rules = { ...DEFAULT_RULES, ...(rules || {}) };
    this.players = bets
      .slice()
      .sort((a, b) => a.seat - b.seat)
      .map((b) => ({
        pid: b.pid,
        seat: b.seat,
        hands: [newHand(b.amount)],
        insurance: 0,
        insuranceDecided: false,
        totalReturn: 0,
        totalWagered: 0,
      }));
    this.dealer = { cards: [], revealed: false };
    this.phase = 'init'; // init | insurance | playing | dealer | done
    this.turn = { pi: 0, hi: 0 };
    this.dealerBlackjack = false;
    this.settled = false;
  }

  _draw() {
    return this.shoe.draw();
  }

  get dealerUp() {
    return this.dealer.cards[0];
  }

  player(pid) {
    return this.players.find((p) => p.pid === pid) || null;
  }

  allCards() {
    const out = this.dealer.cards.slice();
    for (const p of this.players) for (const h of p.hands) out.push(...h.cards);
    return out;
  }

  deal() {
    if (this.phase !== 'init') throw new Error('Kartlar zaten dağıtıldı');
    if (this.players.length === 0) throw new Error('Oyuncu yok');
    for (let pass = 0; pass < 2; pass++) {
      for (const p of this.players) p.hands[0].cards.push(this._draw());
      this.dealer.cards.push(this._draw());
    }
    if (this.rules.insurance && this.dealerUp.r === 'A') {
      this.phase = 'insurance';
    } else {
      this._afterInsurance();
    }
  }

  insuranceCost(pid) {
    const p = this.player(pid);
    if (!p || this.phase !== 'insurance' || p.insuranceDecided) return 0;
    return Math.floor(p.hands[0].bet / 2);
  }

  // take=true ise sigorta alınır; maliyeti çağıran taraf (masa) çipten düşer
  setInsurance(pid, take) {
    const p = this.player(pid);
    if (!p || this.phase !== 'insurance' || p.insuranceDecided) return false;
    p.insuranceDecided = true;
    if (take) p.insurance = Math.floor(p.hands[0].bet / 2);
    return true;
  }

  allInsuranceDecided() {
    return this.players.every((p) => p.insuranceDecided);
  }

  finishInsurance() {
    if (this.phase !== 'insurance') return;
    for (const p of this.players) p.insuranceDecided = true;
    this._afterInsurance();
  }

  _afterInsurance() {
    // Kurpiyer As veya 10 değerli gösteriyorsa kapalı karta bakar
    if (rankValue(this.dealerUp.r) >= 10 && isNatural(this.dealer.cards)) {
      this.dealer.revealed = true;
      this.dealerBlackjack = true;
      for (const p of this.players) for (const h of p.hands) h.done = true;
      this.phase = 'done';
      this.settle();
      return;
    }
    for (const p of this.players) {
      const h = p.hands[0];
      if (isNatural(h.cards)) h.done = true;
    }
    this.phase = 'playing';
    this.turn = { pi: 0, hi: 0 };
    this._advance();
  }

  _advance() {
    while (this.turn.pi < this.players.length) {
      const p = this.players[this.turn.pi];
      while (this.turn.hi < p.hands.length) {
        const h = p.hands[this.turn.hi];
        if (!h.done && h.cards.length === 1) {
          // Bölünmüş elin ikinci kartı, el sırası gelince verilir
          h.cards.push(this._draw());
          if (h.splitAces && !this.rules.hitSplitAces) {
            const canResplit = this.rules.resplitAces && h.cards[1].r === 'A' && p.hands.length < this.rules.maxHands;
            if (!canResplit) h.done = true;
          }
        }
        if (!h.done) {
          const t = handTotal(h.cards).total;
          if (t > 21) {
            h.busted = true;
            h.done = true;
          } else if (t === 21) {
            h.done = true;
          }
        }
        if (!h.done) return h;
        this.turn.hi++;
      }
      this.turn.pi++;
      this.turn.hi = 0;
    }
    this.phase = 'dealer';
    return null;
  }

  activeHand() {
    if (this.phase !== 'playing') return null;
    const p = this.players[this.turn.pi];
    if (!p) return null;
    return { player: p, hand: p.hands[this.turn.hi], handIndex: this.turn.hi };
  }

  legalActions(pid) {
    const a = this.activeHand();
    if (!a || a.player.pid !== pid) return [];
    const { player: p, hand: h } = a;
    const acts = [];
    const two = h.cards.length === 2;
    const splitAcesLocked = h.splitAces && !this.rules.hitSplitAces;
    if (!splitAcesLocked) acts.push('hit');
    acts.push('stand');
    if (two && !splitAcesLocked && (!h.fromSplit || this.rules.doubleAfterSplit)) acts.push('double');
    if (two && rankValue(h.cards[0].r) === rankValue(h.cards[1].r) && p.hands.length < this.rules.maxHands) {
      const aces = h.cards[0].r === 'A';
      if (!aces || !h.splitAces || this.rules.resplitAces) acts.push('split');
    }
    if (two && this.rules.surrender && !h.fromSplit && p.hands.length === 1) acts.push('surrender');
    return acts;
  }

  // Ek bahis gerektiren hamlenin maliyeti
  actionCost(pid, action) {
    const a = this.activeHand();
    if (!a || a.player.pid !== pid) return 0;
    if (action === 'double' || action === 'split') return a.hand.bet;
    return 0;
  }

  act(pid, action) {
    const a = this.activeHand();
    if (!a) return { ok: false, error: 'Şu an hamle sırası yok' };
    if (a.player.pid !== pid) return { ok: false, error: 'Sıra sende değil' };
    if (!this.legalActions(pid).includes(action)) return { ok: false, error: 'Bu hamle şu an yapılamaz' };
    const { player: p, hand: h } = a;
    switch (action) {
      case 'hit': {
        h.cards.push(this._draw());
        const t = handTotal(h.cards).total;
        if (t > 21) {
          h.busted = true;
          h.done = true;
        } else if (t === 21) h.done = true;
        break;
      }
      case 'stand':
        h.done = true;
        break;
      case 'double': {
        h.bet *= 2;
        h.doubled = true;
        h.cards.push(this._draw());
        if (handTotal(h.cards).total > 21) h.busted = true;
        h.done = true;
        break;
      }
      case 'split': {
        const moved = h.cards.pop();
        const aces = moved.r === 'A';
        h.fromSplit = true;
        h.splitAces = aces;
        const nh = newHand(h.bet, { fromSplit: true, splitAces: aces });
        nh.cards.push(moved);
        p.hands.splice(this.turn.hi + 1, 0, nh);
        h.cards.push(this._draw());
        if (aces && !this.rules.hitSplitAces) {
          const canResplit = this.rules.resplitAces && h.cards[1].r === 'A' && p.hands.length < this.rules.maxHands;
          if (!canResplit) h.done = true;
        }
        if (!h.done && handTotal(h.cards).total === 21) h.done = true;
        break;
      }
      case 'surrender':
        h.surrendered = true;
        h.done = true;
        break;
      default:
        return { ok: false, error: 'Bilinmeyen hamle' };
    }
    if (h.done) {
      this.turn.hi++;
    }
    this._advance();
    return { ok: true };
  }

  // Süre dolduğunda / oyuncu ayrıldığında
  forceStand(pid) {
    const a = this.activeHand();
    if (!a || a.player.pid !== pid) return false;
    a.hand.done = true;
    this.turn.hi++;
    this._advance();
    return true;
  }

  dealerNeedsToPlay() {
    return this.players.some((p) =>
      p.hands.some((h) => !h.busted && !h.surrendered && !isNatural(h.cards, h.fromSplit))
    );
  }

  dealerReveal() {
    this.dealer.revealed = true;
  }

  dealerShouldHit() {
    const { total, soft } = handTotal(this.dealer.cards);
    if (total < 17) return true;
    if (total === 17 && soft && this.rules.hitSoft17) return true;
    return false;
  }

  // Kurpiyer bir kart çeker; çekecek bir şey yoksa false döner
  dealerStep() {
    if (this.phase !== 'dealer') return false;
    this.dealer.revealed = true;
    if (this.dealerNeedsToPlay() && this.dealerShouldHit()) {
      this.dealer.cards.push(this._draw());
      return true;
    }
    return false;
  }

  playDealerFully() {
    this.dealerReveal();
    while (this.dealerStep()) {
      /* kurpiyer çekiyor */
    }
  }

  settle() {
    if (this.settled) return this.results();
    this.dealer.revealed = true;
    const d = handTotal(this.dealer.cards).total;
    const dBJ = isNatural(this.dealer.cards);
    const payoutRatio = this.rules.blackjackPayout;
    for (const p of this.players) {
      let ret = 0;
      let wagered = p.insurance;
      if (p.insurance > 0 && dBJ) ret += p.insurance * 3;
      for (const h of p.hands) {
        wagered += h.bet;
        let pay = 0;
        if (h.surrendered) {
          pay = Math.floor(h.bet / 2);
          h.result = 'surrender';
        } else if (h.busted) {
          pay = 0;
          h.result = 'bust';
        } else if (isNatural(h.cards, h.fromSplit)) {
          if (dBJ) {
            pay = h.bet;
            h.result = 'push';
          } else {
            pay = h.bet + Math.floor(h.bet * payoutRatio);
            h.result = 'blackjack';
          }
        } else if (dBJ) {
          pay = 0;
          h.result = 'lose';
        } else {
          const t = handTotal(h.cards).total;
          if (d > 21 || t > d) {
            pay = h.bet * 2;
            h.result = 'win';
          } else if (t === d) {
            pay = h.bet;
            h.result = 'push';
          } else {
            pay = 0;
            h.result = 'lose';
          }
        }
        h.payout = pay;
        ret += pay;
      }
      p.totalReturn = ret;
      p.totalWagered = wagered;
    }
    this.phase = 'done';
    this.settled = true;
    return this.results();
  }

  results() {
    return this.players.map((p) => ({
      pid: p.pid,
      totalReturn: p.totalReturn,
      totalWagered: p.totalWagered,
      net: p.totalReturn - p.totalWagered,
    }));
  }

  // İstemciye gönderilecek görünüm: kapalı kart açılana kadar gizli kalır
  view() {
    const dealerCards = this.dealer.cards.map((c, i) =>
      i === 1 && !this.dealer.revealed ? { hidden: true } : { r: c.r, s: c.s }
    );
    const visible = this.dealer.revealed ? this.dealer.cards : this.dealer.cards.slice(0, 1);
    const dv = handTotal(visible);
    const a = this.activeHand();
    return {
      phase: this.phase,
      dealer: {
        cards: dealerCards,
        total: dv.total,
        soft: dv.soft,
        revealed: this.dealer.revealed,
        blackjack: this.dealer.revealed && isNatural(this.dealer.cards),
      },
      dealerBlackjack: this.dealerBlackjack,
      insuranceOffered: this.phase === 'insurance',
      turn: a ? { pid: a.player.pid, handIndex: a.handIndex, legal: this.legalActions(a.player.pid) } : null,
      players: this.players.map((p) => ({
        pid: p.pid,
        seat: p.seat,
        insurance: p.insurance,
        insuranceDecided: p.insuranceDecided,
        totalReturn: this.settled ? p.totalReturn : null,
        net: this.settled ? p.totalReturn - p.totalWagered : null,
        hands: p.hands.map((h) => {
          const t = handTotal(h.cards);
          return {
            cards: h.cards.map((c) => ({ r: c.r, s: c.s })),
            bet: h.bet,
            total: t.total,
            soft: t.soft,
            done: h.done,
            busted: h.busted,
            surrendered: h.surrendered,
            doubled: h.doubled,
            natural: isNatural(h.cards, h.fromSplit),
            result: h.result,
            payout: h.payout,
          };
        }),
      })),
    };
  }
}

module.exports = { Round, DEFAULT_RULES, isNatural };
