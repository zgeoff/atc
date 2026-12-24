import { expect, test } from 'bun:test';
import { pickEjectRefusal } from './pick-eject-refusal';

test.each<{
  label: string;
  facts: Parameters<typeof pickEjectRefusal>[0];
  refusal: ReturnType<typeof pickEjectRefusal>;
}>([
  {
    label: 'an eligible session',
    facts: {
      hasHeadless: true,
      hasResumableTranscript: true,
      hasRuntime: true,
      hasTerminal: true,
      hasAgentSession: true,
    },
    refusal: null,
  },
  {
    label: 'an agent with no headless mode',
    facts: {
      hasHeadless: false,
      hasResumableTranscript: false,
      hasRuntime: true,
      hasTerminal: true,
      hasAgentSession: true,
    },
    refusal: 'unsupported',
  },
  {
    label: 'a session with no transcript to resume',
    facts: {
      hasHeadless: true,
      hasResumableTranscript: false,
      hasRuntime: true,
      hasTerminal: false,
      hasAgentSession: false,
    },
    refusal: 'no_transcript',
  },
  {
    label: 'a session with no runtime',
    facts: {
      hasHeadless: true,
      hasResumableTranscript: true,
      hasRuntime: false,
      hasTerminal: true,
      hasAgentSession: true,
    },
    refusal: 'missing',
  },
  {
    label: 'a session with no terminal',
    facts: {
      hasHeadless: true,
      hasResumableTranscript: true,
      hasRuntime: true,
      hasTerminal: false,
      hasAgentSession: true,
    },
    refusal: 'missing',
  },
  {
    label: 'a session not yet reporting its agent session id',
    facts: {
      hasHeadless: true,
      hasResumableTranscript: true,
      hasRuntime: true,
      hasTerminal: true,
      hasAgentSession: false,
    },
    refusal: 'missing',
  },
])('it answers $refusal for $label', (row) => {
  expect(pickEjectRefusal(row.facts)).toBe(row.refusal);
});
