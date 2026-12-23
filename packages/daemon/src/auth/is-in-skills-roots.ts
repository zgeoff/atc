// Compares the paths as named, so the check reads nothing on the daemon's host. The owner lists each
// root, so a link inside one is the owner's to place.
export function isInSkillsRoots(skill: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const parent = root === '/' ? root : `${root}/`;

    return skill === root || skill.startsWith(parent);
  });
}
