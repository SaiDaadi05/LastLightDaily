// An in-memory stand-in for Devvit's Redis, for tests.
/* eslint-disable @typescript-eslint/require-await */
/** Just enough of Devvit's Redis for the community code, kept in memory. */
export class FakeRedis {
  s = new Map<string, string>();
  async get(k: string) {
    return this.s.get(k);
  }
  async set(k: string, v: string) {
    this.s.set(k, v);
    return 'OK';
  }
  async del(...ks: string[]) {
    for (const k of ks) {
      this.s.delete(k);
      this.h.delete(k);
    }
  }
  async expire() {}
  h = new Map<string, Map<string, string>>();
  z = new Map<string, Map<string, number>>();
  private hash(k: string) {
    let m = this.h.get(k);
    if (!m) this.h.set(k, (m = new Map()));
    return m;
  }
  private zset(k: string) {
    let m = this.z.get(k);
    if (!m) this.z.set(k, (m = new Map()));
    return m;
  }
  async hGet(k: string, f: string) {
    return this.h.get(k)?.get(f);
  }
  async hGetAll(k: string) {
    return Object.fromEntries(this.h.get(k) ?? []);
  }
  async hKeys(k: string) {
    return [...(this.h.get(k)?.keys() ?? [])];
  }
  async hMGet(k: string, fs: string[]) {
    return fs.map((f) => this.h.get(k)?.get(f) ?? null);
  }
  async hSet(k: string, fv: Record<string, string>) {
    for (const [f, v] of Object.entries(fv)) this.hash(k).set(f, v);
    return Object.keys(fv).length;
  }
  async hSetNX(k: string, f: string, v: string) {
    if (this.hash(k).has(f)) return 0;
    this.hash(k).set(f, v);
    return 1;
  }
  async hIncrBy(k: string, f: string, by: number) {
    const n = Number(this.hash(k).get(f) ?? 0) + by;
    this.hash(k).set(f, String(n));
    return n;
  }
  async hDel(k: string, fs: string[]) {
    for (const f of fs) this.hash(k).delete(f);
    return fs.length;
  }
  async zAdd(k: string, ...ms: { member: string; score: number }[]) {
    for (const m of ms) this.zset(k).set(m.member, m.score);
    return ms.length;
  }
  async zIncrBy(k: string, m: string, by: number) {
    const n = (this.zset(k).get(m) ?? 0) + by;
    this.zset(k).set(m, n);
    return n;
  }
  async zScore(k: string, m: string) {
    return this.z.get(k)?.get(m);
  }
  async zRange(k: string, start: number, stop: number, o?: { reverse?: boolean }) {
    const all = [...(this.z.get(k) ?? [])].map(([member, score]) => ({ member, score }));
    all.sort((a, b) => (o?.reverse ? b.score - a.score : a.score - b.score));
    return all.slice(start, stop + 1);
  }
}

