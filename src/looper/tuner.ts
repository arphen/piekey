import { applyVocalAutotune, type AutotuneSettings } from "./autotune";
import type { TuneRequest } from "./tuneWorker";

// Autotune takes about a tenth of a second per second of singing. On the page's own thread that held up
// the drums, which are booked only a fraction of a second ahead, so it runs in a worker, one take at a
// time. A newer request under the same key replaces one still waiting; the replaced one resolves to null.

interface Job {
  key: string;
  request: TuneRequest;
  done: (tuned: Float32Array | null) => void;
}

export class Tuner {
  private worker: Worker | null = null;
  private broken = false;
  private serial = 0;
  private running: Job | null = null;
  private waiting: Job[] = [];

  tune(key: string, samples: Float32Array, sampleRate: number, settings: AutotuneSettings): Promise<Float32Array | null> {
    return new Promise((done) => {
      this.waiting = this.waiting.filter((job) => {
        if (job.key !== key) return true;
        job.done(null);
        return false;
      });
      this.waiting.push({ key, request: { serial: ++this.serial, samples, sampleRate, settings: { ...settings } }, done });
      this.next();
    });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const job of [this.running, ...this.waiting]) job?.done(null);
    this.running = null;
    this.waiting = [];
  }

  private next(): void {
    if (this.running) return;
    const job = this.waiting.shift();
    if (!job) return;
    this.running = job;
    const worker = this.open();
    if (worker) worker.postMessage(job.request);
    else this.finishHere();
  }

  private finish(tuned: Float32Array): void {
    const job = this.running;
    this.running = null;
    job?.done(tuned);
    this.next();
  }

  /** No worker (old browser, blocked script): tune on the page, slower but right. */
  private finishHere(): void {
    const job = this.running;
    if (job) this.finish(applyVocalAutotune(job.request.samples, job.request.sampleRate, job.request.settings));
  }

  private open(): Worker | null {
    if (this.worker || this.broken || typeof Worker === "undefined") return this.worker;
    try {
      const worker = new Worker(new URL("./tuneWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<{ serial: number; samples: Float32Array }>) => {
        if (data.serial === this.running?.request.serial) this.finish(data.samples);
      };
      worker.onerror = () => {
        worker.terminate();
        this.worker = null;
        this.broken = true;
        this.finishHere();
      };
      this.worker = worker;
    } catch {
      this.broken = true;
    }
    return this.worker;
  }
}
