import { expect, test } from 'bun:test';
import { pickEjectRefusal } from './pick-eject-refusal';

test.each([
  {
    isListed: true,
    canProceed: true,
    hasHeadless: true,
    isResumable: true,
    hasSameTerminal: true,
    refusal: null,
  },
  {
    isListed: false,
    canProceed: true,
    hasHeadless: true,
    isResumable: true,
    hasSameTerminal: true,
    refusal: 'missing',
  },
  {
    isListed: true,
    canProceed: false,
    hasHeadless: true,
    isResumable: true,
    hasSameTerminal: true,
    refusal: 'missing',
  },
  {
    isListed: true,
    canProceed: true,
    hasHeadless: false,
    isResumable: true,
    hasSameTerminal: true,
    refusal: 'unsupported',
  },
  {
    isListed: true,
    canProceed: true,
    hasHeadless: true,
    isResumable: false,
    hasSameTerminal: true,
    refusal: 'no_transcript',
  },
  {
    isListed: true,
    canProceed: true,
    hasHeadless: true,
    isResumable: true,
    hasSameTerminal: false,
    refusal: 'missing',
  },
  {
    isListed: true,
    canProceed: false,
    hasHeadless: false,
    isResumable: true,
    hasSameTerminal: true,
    refusal: 'missing',
  },
  {
    isListed: true,
    canProceed: true,
    hasHeadless: false,
    isResumable: false,
    hasSameTerminal: true,
    refusal: 'unsupported',
  },
])(
  'it picks $refusal for an eject of listed $isListed, in access $canProceed, headless $hasHeadless, resumable $isResumable and on the same terminal $hasSameTerminal',
  (row) => {
    expect(pickEjectRefusal(row)).toBe(row.refusal);
  },
);
