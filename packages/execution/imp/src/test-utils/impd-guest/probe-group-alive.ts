// True while the process group still has a member: signal 0 checks the group without touching it.
export function probeGroupAlive(group: number): boolean {
  try {
    process.kill(-group, 0);

    return true;
  } catch {
    return false;
  }
}
