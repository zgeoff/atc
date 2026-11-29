// A sequence holds the body of an OSC 7501 sequence, the text after `7501;`. A reset is a full
// reset, which ends every record.
type StatusScan = { readonly kind: 'sequence'; readonly body: string } | { readonly kind: 'reset' };

export interface StatusScanner {
  // Scans one chunk of the program's output and returns what it held, in order. A sequence that
  // the chunk leaves open completes on a later chunk.
  readonly write: (data: string) => StatusScan[];
  readonly reset: () => void;
}

type ParserState =
  | 'ground'
  | 'escape'
  | 'escape-intermediate'
  | 'csi'
  | 'osc'
  | 'osc-escape'
  | 'string'
  | 'string-escape';

const ESC = '\u001B';
const BEL = '\u0007';
const ST_C1 = '\u009C';
const PREFIX = '7501;';

// The limit counts the whole sequence, from ESC ] through the terminator.
const MAX_SEQUENCE_BYTES = 4096;
const INTRODUCER_BYTES = 2;

// Finds the OSC 7501 sequences in a chunk of PTY output. It reads the chunk as it arrives, in
// the output path, because the screen model parses on a later tick and an answer to a query
// must reach the program before any client sees the chunk.
export function createStatusScanner(): StatusScanner {
  let parser: ParserState = 'ground';
  let body = '';
  let isCollecting = false;
  let isOversize = false;
  let sequenceBytes = 0;
  const scans: StatusScan[] = [];

  const finishOSC = (terminator: string): void => {
    const totalBytes = sequenceBytes + Buffer.byteLength(terminator, 'utf8');

    if (
      isCollecting &&
      !isOversize &&
      totalBytes <= MAX_SEQUENCE_BYTES &&
      body.startsWith(PREFIX)
    ) {
      scans.push({ kind: 'sequence', body: body.slice(PREFIX.length) });
    }

    parser = 'ground';
    body = '';
    isCollecting = false;
    isOversize = false;
  };

  const abortOSC = (): void => {
    parser = 'ground';
    body = '';
    isCollecting = false;
    isOversize = false;
  };

  const advance = (char: string): void => {
    if (char === '\u0018' || char === '\u001A') {
      abortOSC();

      return;
    }

    if (parser === 'osc') {
      advanceOSC(char);

      return;
    }

    if (parser === 'osc-escape') {
      if (char === '\\') {
        finishOSC(`${ESC}\\`);
      } else {
        // any other byte after ESC cancels the string and starts a new sequence
        abortOSC();
        advance(ESC);
        advance(char);
      }

      return;
    }

    if (parser === 'string') {
      if (char === BEL || char === ST_C1) {
        parser = 'ground';
      } else if (char === ESC) {
        parser = 'string-escape';
      }

      return;
    }

    if (parser === 'string-escape') {
      parser = 'ground';

      if (char !== '\\') {
        advance(ESC);
        advance(char);
      }

      return;
    }

    if (char === ESC) {
      parser = 'escape';

      return;
    }

    if (parser === 'escape') {
      advanceEscape(char);
    } else if (parser === 'escape-intermediate') {
      if (char >= '0' && char <= '~') {
        parser = 'ground';
      }
    } else if (parser === 'csi' && char >= '@' && char <= '~') {
      parser = 'ground';
    }
  };

  const advanceOSC = (char: string): void => {
    if (char === BEL || char === ST_C1) {
      finishOSC(char);

      return;
    }

    if (char === ESC) {
      parser = 'osc-escape';

      return;
    }

    if (!isCollecting) {
      return;
    }

    sequenceBytes += Buffer.byteLength(char, 'utf8');

    if (body.length < PREFIX.length) {
      body += char;

      // Any other OSC is not ours, so it is skipped without being kept.
      if (body.length === PREFIX.length && body !== PREFIX) {
        isCollecting = false;
        body = '';
      }

      return;
    }

    if (isOversize || sequenceBytes >= MAX_SEQUENCE_BYTES) {
      isOversize = true;
      body = '';

      return;
    }

    body += char;
  };

  const advanceEscape = (char: string): void => {
    parser = 'ground';

    if (char === '[') {
      parser = 'csi';
    } else if (char === ']') {
      parser = 'osc';
      body = '';
      isCollecting = true;
      isOversize = false;
      sequenceBytes = INTRODUCER_BYTES;
    } else if (char === 'P' || char === 'X' || char === '^' || char === '_') {
      parser = 'string';
    } else if (char === 'c') {
      scans.push({ kind: 'reset' });
    } else if (char >= ' ' && char <= '/') {
      parser = 'escape-intermediate';
    }
  };

  return {
    write: (data) => {
      scans.length = 0;

      for (const char of data) {
        advance(char);
      }

      return [...scans];
    },
    reset: () => {
      parser = 'ground';
      body = '';
      isCollecting = false;
      isOversize = false;
    },
  };
}
