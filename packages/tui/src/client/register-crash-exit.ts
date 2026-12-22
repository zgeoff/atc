export function registerCrashExit(restore: () => void): void {
  const exitOnCrash = (error: unknown) => {
    restore();

    console.error(error);
    process.exit(1);
  };

  // Bun sends an unhandled rejection to its own event, never to uncaughtException.
  process.on('uncaughtException', exitOnCrash);
  process.on('unhandledRejection', exitOnCrash);
}
