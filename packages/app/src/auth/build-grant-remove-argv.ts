const GRANT_REMOVE_WORDS = ['auth', 'grant', 'remove'] as const;

// A grant ID can start with one dash, which gunshi reads as a group of short flags, so
// the v or h in it would print the version or the help. gunshi has no setting that turns
// flag groups off, and it takes only what follows `--` as it is written.
export function buildGrantRemoveArgv(argv: readonly string[]): readonly string[] {
  const start = countDaemonArgs(argv);

  if (!GRANT_REMOVE_WORDS.every((word, offset) => argv[start + offset] === word)) {
    return argv;
  }

  const args = argv.slice(start + GRANT_REMOVE_WORDS.length);
  const terminator = args.indexOf('--');
  const parsed = terminator === -1 ? args : args.slice(0, terminator);
  const literal = terminator === -1 ? [] : args.slice(terminator + 1);
  const dashed = parsed.filter((arg) => isDashedID(arg));

  if (dashed.length === 0) {
    return argv;
  }

  return [
    ...argv.slice(0, start + GRANT_REMOVE_WORDS.length),
    ...parsed.filter((arg) => !isDashedID(arg)),
    '--',
    ...dashed,
    ...literal,
  ];
}

// the command comes first, or right after a --daemon that names the machine
function countDaemonArgs(argv: readonly string[]): number {
  if (argv[0] === '--daemon') {
    return 2;
  }

  return argv[0]?.startsWith('--daemon=') === true ? 1 : 0;
}

function isDashedID(arg: string): boolean {
  return arg.length > 2 && arg.startsWith('-') && !arg.startsWith('--');
}
