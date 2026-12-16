/** Coins. Lives in save.data.coins. There's no debt: spend() refuses if you can't afford it. */
export class Wallet {
  constructor(economy) { this.economy = economy; }

  get coins() { return this.economy.save.data.coins; }

  add(n) {
    n = Math.floor(n);
    if (!(n > 0)) return false;
    this.economy.save.data.coins += n;
    this.economy._changed({ type: 'coins', delta: n, coins: this.coins });
    return true;
  }

  spend(n) {
    n = Math.floor(n);
    if (!(n >= 0) || n > this.coins) return false;
    if (n === 0) return true;
    this.economy.save.data.coins -= n;
    this.economy._changed({ type: 'coins', delta: -n, coins: this.coins });
    return true;
  }

  canAfford(n) { return n <= this.coins; }
}
