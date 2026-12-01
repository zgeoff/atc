import { writeFileSync } from 'node:fs';

export function writePidFile(pidFile: string, pid: number): void {
  writeFileSync(pidFile, String(pid));
}
