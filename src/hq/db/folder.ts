import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The embedded database is a folder, and two servers writing to one folder destroy it. A small file beside the folder says who has it.
 * It is touched every ten seconds, so one left behind by a crash or a power cut stops counting after a minute.
 */
export function claimFolder(dir: string): () => void {
  const lock = `${dir}.lock`, mine = String(process.pid);
  mkdirSync(path.dirname(lock), { recursive: true });
  try { writeFileSync(lock, mine, { flag: 'wx' }); } catch {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (pid !== process.pid && Date.now() - statSync(lock).mtimeMs < 60_000 && alive(pid)) throw new Error(`The local headquarters is already open in another window (process ${pid}). Use that one, or close it first.`);
    writeFileSync(lock, mine);
  }
  const beat = setInterval(() => { try { utimesSync(lock, new Date(), new Date()); } catch { /* removed */ } }, 10_000);
  beat.unref();
  const release = () => { clearInterval(beat); try { if (readFileSync(lock, 'utf8') === mine) rmSync(lock); } catch { /* gone */ } };
  process.once('exit', release);
  return release;
}
function alive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
