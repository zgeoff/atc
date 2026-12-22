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

  if (response.status === 404) {
    return null;
  }

  const body = await readWholeBody(response);

  if (response.ok) {
    return body;
  }

  const text = new TextDecoder().decode(body);

  if (isMissingFileAnswer(text)) {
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

const FILE_ERROR_SCHEMA = z.object({ code: z.literal('ENOENT') });

function isMissingFileAnswer(text: string): boolean {
  try {
    return FILE_ERROR_SCHEMA.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}
