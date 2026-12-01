const NOBODY = 65_534;

export interface UnprivilegedUser {
  readonly uid: number;
  readonly gid: number;
}

export function resolveUnprivilegedUser(): UnprivilegedUser {
  const uid = process.getuid?.() ?? NOBODY;

  return uid === 0 ? { uid: NOBODY, gid: NOBODY } : { uid, gid: process.getgid?.() ?? NOBODY };
}
