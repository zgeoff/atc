import { createBackgroundWork } from '@zgeoff/std';

export interface ProcessIO {
  readonly print: (line: string) => void;
  readonly printError: (line: string) => void;
  readonly setExitCode: (code: number) => void;
  readonly exit: (code: number) => void;
  readonly registerSignal: (
    signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP',
    listener: () => Promise<void>,
  ) => void;
}

// A command whose signal handler fails can no longer stop cleanly, so it ends with an error.
const signalWork = createBackgroundWork({
  onError: (error) => {
    console.error(error);
    process.exit(1);
  },
});

export const PROCESS_IO: ProcessIO = {
  print: (line) => {
    console.log(line);
  },
  printError: (line) => {
    console.error(line);
  },
  setExitCode: (code) => {
    process.exitCode = code;
  },
  exit: (code) => {
    process.exit(code);
  },
  registerSignal: (signal, listener) => {
    process.on(signal, () => {
      signalWork.run(`handle ${signal}`, listener);
    });
  },
};
