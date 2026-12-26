import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';

/** What the engine thinks of a position, from the side to move. Mates count as about 100 pawns. */
export interface Verdict { best: string; cp: number; second: number | null }

const PLACES = ['/usr/games/stockfish', '/usr/bin/stockfish', '/usr/local/bin/stockfish'];
export const findEngine = (path: string) => (path ? [path] : PLACES).find((p) => existsSync(p));

/**
 * Stockfish as a separate program with the lowest priority, so games and payments never wait for it.
 * It searches a fixed number of positions instead of a fixed time, so a slow server gives the same answer.
 */
export class Engine {
  private proc?: ChildProcessWithoutNullStreams;
  private listen?: (line: string) => void;
  private queue: Promise<unknown> = Promise.resolve();
  private path: string;
  private options: Record<string, string | number>;
  private idle?: NodeJS.Timeout;
  /** It holds about 150 MB of memory, so it closes after some quiet time and starts again when needed. */
  private restAfter: number;
  constructor(path: string, options: Record<string, string | number> = {}, restAfter = 120_000) { this.path = path; this.options = options; this.restAfter = restAfter; }
  get running() { return !!this.proc; }

  /** One position at a time. */
  analyse(fen: string, nodes: number): Promise<Verdict> {
    const job = this.queue.then(() => this.run(fen, nodes));
    this.queue = job.catch(() => {});
    return job;
  }
  stop() { clearTimeout(this.idle); this.proc?.kill(); this.proc = undefined; }

  private start() {
    const p = this.proc = spawn('nice', ['-n', '19', this.path]);
    let rest = '';
    p.stdout.on('data', (d) => { const lines = (rest + d).split('\n'); rest = lines.pop()!; for (const l of lines) this.listen?.(l.trim()); });
    p.stderr.resume();
    p.stdin.on('error', () => {});
    const gone = () => { if (this.proc === p) { this.proc = undefined; this.listen?.('gone'); } };
    p.on('error', gone); p.on('exit', gone);
    const o = { Threads: 1, Hash: 16, MultiPV: 2, ...this.options };
    p.stdin.write(`uci\n${Object.entries(o).map(([k, v]) => `setoption name ${k} value ${v}\n`).join('')}`);
    return p;
  }
  private run(fen: string, nodes: number) {
    clearTimeout(this.idle);
    const p = this.proc ?? this.start();
    return new Promise<Verdict>((ok, fail) => {
      const cp: (number | undefined)[] = [];
      const end = (e?: Error) => { clearTimeout(timer); this.listen = undefined; if (e) { this.stop(); fail(e); } };
      const timer = setTimeout(() => end(new Error('The chess engine did not answer.')), 60_000);
      this.listen = (l) => {
        if (l === 'gone') return end(new Error('The chess engine stopped.'));
        const s = /^info .*?\bmultipv (\d+) .*?score (cp|mate) (-?\d+)\b(?! (?:lower|upper)bound)/.exec(l);
        if (s) cp[Number(s[1])] = s[2] === 'cp' ? Number(s[3]) : Number(s[3]) > 0 ? 10_000 - Number(s[3]) : -10_000 - Number(s[3]);
        const b = /^bestmove (\S+)/.exec(l);
        if (b) { end(); this.idle = setTimeout(() => this.stop(), this.restAfter).unref(); ok({ best: b[1]!, cp: cp[1] ?? 0, second: cp[2] ?? null }); }
      };
      p.stdin.write(`ucinewgame\nposition fen ${fen}\ngo nodes ${nodes}\n`);
    });
  }
}
