import { expect, test } from 'bun:test';
import { collectOutputChunks } from './collect-output-chunks';

test('it streams an answer that replaces a dropped one on a line of its own', () => {
  const start = { printed: new Set<never>(), streamed: '', isCleared: false };

  const draft = collectOutputChunks(
    {
      entries: [],
      docs: {
        'pi.live': { generation: { message: { content: [{ type: 'text', text: 'The dra' }] } } },
      },
    },
    null,
    start,
  );

  const cleared = collectOutputChunks({ entries: [], docs: {} }, null, draft.progress);

  const restart = collectOutputChunks(
    {
      entries: [],
      docs: {
        'pi.live': { generation: { message: { content: [{ type: 'text', text: 'The' }] } } },
      },
    },
    null,
    cleared.progress,
  );

  const grown = collectOutputChunks(
    {
      entries: [],
      docs: {
        'pi.live': {
          generation: { message: { content: [{ type: 'text', text: 'The notes are counted.' }] } },
        },
      },
    },
    null,
    restart.progress,
  );

  expect([draft, cleared, restart, grown].map((step) => step.chunks)).toStrictEqual([
    ['The dra'],
    [],
    ['\nThe'],
    [' notes are counted.'],
  ]);
});
