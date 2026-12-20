// Horloge et minuteries factices pour tester sans attendre.
export class FakeClock {
  constructor(start = Date.UTC(2026, 11, 20, 15, 0, 0)) {
    this.t = start;
    this.jobs = [];
    this.seq = 0;
    this.setTimeout = (fn, ms) => {
      const job = { id: ++this.seq, at: this.t + ms, fn };
      this.jobs.push(job);
      return job.id;
    };
    this.clearTimeout = (id) => {
      this.jobs = this.jobs.filter((j) => j.id !== id);
    };
  }
  now = () => this.t;
  async advance(ms) {
    const end = this.t + ms;
    for (;;) {
      const due = this.jobs.filter((j) => j.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.jobs = this.jobs.filter((j) => j !== due);
      this.t = due.at;
      due.fn();
      await new Promise((r) => setImmediate(r));
    }
    this.t = end;
  }
}

export const silent = { error() {}, warn() {}, log() {} };
