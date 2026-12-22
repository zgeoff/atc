import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { z } from 'zod';
import { scrubToken } from './scrub-token';
import { SpritesApiError } from './sprites-api-error';

interface SpriteFileRequest {
  readonly apiURL: string;
  readonly token: string;
  readonly sprite: string;
  readonly path: string;
}

// Bun's `fetch` resolves with part of a compressed body that was cut short but framed correctly,
// and the SDK reads a file through it. This asks for gzip alone and unpacks it, so a cut file rejects.
export async function readSpriteFile(request: SpriteFileRequest): Promise<Uint8Array | null> {
  const url = new URL(
    `${request.apiURL.replace(/\/+$/u, '')}/v1/sprites/${encodeURIComponent(request.sprite)}/fs/read`,
  );

  url.searchParams.set('path', request.path);
  url.searchParams.set('workingDir', '/');

  const response = await fetch(url, {
    headers: { authorization: `Bearer ${request.token}`, 'accept-encoding': 'gzip' },
    decompress: false,
  });

  const body = await readWholeBody(response);

  if (response.ok) {
    return body;
  }

  const text = new TextDecoder().decode(body);

  if (isMissingFileAnswer(response.status, text)) {
    return null;
  }

  throw new SpritesApiError(
    response.status,
    `reading ${request.path} on sprite ${request.sprite} failed: ${scrubToken(text, request.token)}`,
  );
}

const gunzipAsync = promisify(gunzip);

async function readWholeBody(response: Response): Promise<Uint8Array> {
  const encoding = response.headers.get('content-encoding') ?? 'identity';

  const sent = await response.bytes();

  if (encoding === 'identity') {
    return sent;
  }

  if (encoding !== 'gzip') {
    throw new SpritesApiError(
      response.status,
      `the Sprites API sent a file as ${encoding}, and atc asked for gzip`,
    );
  }

  const unpacked = await gunzipAsync(sent);

  return new Uint8Array(unpacked);
}

// The API answers 404 for a missing file with no code. A code beside it, such as EACCES, overrules
// the status, because a caller writes a new file over one it reads as missing.
function isMissingFileAnswer(status: number, text: string): boolean {
  const code = findErrorCode(text);

  return code === null ? status === 404 : code === 'ENOENT';
}

const FILE_ERROR_SCHEMA = z.object({ code: z.union([z.string().min(1), z.number()]) });

function findErrorCode(text: string): string | number | null {
  try {
    const parsed = FILE_ERROR_SCHEMA.safeParse(JSON.parse(text));

    return parsed.success ? parsed.data.code : null;
  } catch {
    return null;
  }
}
