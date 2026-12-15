import type { Context } from '@earendil-works/chord/context';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { Models } from '@earendil-works/pi-ai';
import type {
  Conversation,
  ConversationView,
  EntryId,
  EntryRecord,
  Observation,
  Harness as PiHarness,
} from '@earendil-works/pi-durable';
import { AssistantEntry, Harness, UsageDoc, createRegistry } from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import type { PiTurnInput, PiTurnLine, StorageHello } from '../types';
import { collectOutputChunks } from './collect-output-chunks';
import type { OutputProgress } from './collect-output-chunks';
import { createOutcomeExtension } from './create-outcome-extension';
import { createSkillsExtension } from './create-skills-extension';
import { findSubmissionOutcome } from './find-submission-outcome';
import { openStorageClient } from './open-storage-client';
import { pickPiTurnEnd } from './pick-pi-turn-end';
import { readAssistantText } from './read-assistant-text';
import { subtractUsage } from './subtract-usage';

interface PiTurnOptions {
  readonly input: PiTurnInput;

  // The session's working directory: the host's own, where every provider starts it.
  readonly cwd: string;
  readonly hello: StorageHello;
  readonly bridgeSocket: string;
  readonly models: Models;

  // The environment each tool call runs its commands in.
  readonly createEnv: (cwd: string) => ExecutionEnv;
  readonly writeLine: (line: PiTurnLine) => void;

  // The largest structured output the turn may report; unset keeps the default of 1 MiB.
  readonly outputCapBytes?: number;
}

const NO_USAGE = { models: {} };

// One turn of a `pi` session. It throws, and prints no end, when its store fails, so the daemon
// ends the turn by its process's exit.
export async function runPiTurn(options: PiTurnOptions): Promise<void> {
  const input = options.input;
  const context = BACKGROUND_CONTEXT;

  const client = await openStorageClient(options.bridgeSocket, options.hello);

  const lost = waitForLoss(client.closed);

  const outcomes = new Map<string, unknown>();

  const registry = createRegistry();
  const codingTools = createCodingTools();

  registry.install(codingTools);

  if (input.outputSchema !== null) {
    registry.install(
      createOutcomeExtension(input.outputSchema, (callID, value) => {
        outcomes.set(callID, value);
      }),
    );
  }

  if (input.skills.length > 0) {
    registry.install(createSkillsExtension(input.skills, options.cwd));
  }

  const harness = await Harness.open(
    client.storage,
    {
      models: options.models,
      registry,
      env: (request) => options.createEnv(request.cwd ?? options.cwd),
      settings: { afterFailedRun: 'continue', compaction: { enabled: true } },
    },
    context,
  );

  const root = await harness.root(context);

  const [provider = '', ...modelParts] = input.model.split('/');

  const enabled = new Set<string>(input.tools);

  await root.configure(
    {
      model: { provider, modelId: modelParts.join('/') },
      ...(input.thinking === null ? {} : { thinkingLevel: input.thinking }),
      cwd: options.cwd,
      tools: { remove: (codingTools.tools ?? []).filter((tool) => !enabled.has(tool.name)) },
    },
    context,
  );

  options.writeLine({ kind: 'started', conversation: String(root.id) });

  if (input.abortUnfinished) {
    await root.abort(context);
  }

  const usageBefore = await harness.snapshot(UsageDoc, root.id, context);
  const startEntry = await readLatestEntryID(root, context);

  const observation = await observeAnswers({
    harness,
    root,
    startEntry,
    writeLine: options.writeLine,
  });

  try {
    harness.resume();

    const submission = await root.submit(
      {
        type: 'input',
        content: input.prompt,
        requestId: `${options.hello.session}:${String(options.hello.turn)}`,
      },
      context,
    );

    const settled = await Promise.race([submission.wait(context), lost]);

    if (settled === 'lost') {
      throw new Error('the storage connection closed during the turn');
    }

    const usageAfter = await harness.snapshot(UsageDoc, root.id, context);
    const entries = await readEntriesAfter(root, startEntry, context);

    const answer = settled.status === 'done' ? (settled.answer ?? null) : null;

    const answerText = await readAnswerText(root, answer);

    const turns = entries.filter((entry) => AssistantEntry.is(entry)).length;
    const inputEntry = settled.status === 'done' ? (settled.entry ?? null) : null;

    const end = pickPiTurnEnd({
      settled,
      answerText,
      outcome:
        inputEntry === null || answer === null
          ? null
          : findSubmissionOutcome(entries, { input: inputEntry, answer }, outcomes),
      takesOutcome: input.outputSchema !== null,
      usage: subtractUsage(usageAfter ?? NO_USAGE, usageBefore ?? NO_USAGE, turns),
      ...(options.outputCapBytes === undefined ? {} : { outputCapBytes: options.outputCapBytes }),
    });

    options.writeLine({ kind: 'end', end });
  } finally {
    observation.detach();
  }

  await harness.close(context);
  await client.storage.close(context);
}

async function waitForLoss(closed: Promise<void>): Promise<'lost'> {
  await closed;

  return 'lost';
}

async function readLatestEntryID(root: Conversation, context: Context): Promise<EntryId | null> {
  const page = await root.entries({ order: 'descending' }, 1, undefined, context);

  return page.items[0]?.id ?? null;
}

interface AnswerWatch {
  readonly harness: PiHarness;
  readonly root: Conversation;
  readonly startEntry: EntryId | null;
  readonly writeLine: PiTurnOptions['writeLine'];
}

// Prints the turn's answers as they stream, each ending its line once it lands.
function observeAnswers(watch: AnswerWatch): Promise<Observation<ConversationView>> {
  let progress: OutputProgress = { printed: new Set(), streamed: '', isCleared: false };

  return watch.harness.observeConversation(
    watch.root.id,
    {
      advance: (call) => {
        if (call.kind !== 'value') {
          return;
        }

        const collected = collectOutputChunks(call.value, watch.startEntry, progress);

        progress = collected.progress;

        for (const text of collected.chunks) {
          watch.writeLine({ kind: 'output', text });
        }
      },
      end: () => {},
    },
    BACKGROUND_CONTEXT,
  );
}

const ENTRY_PAGE = 200;

async function readEntriesAfter(
  root: Conversation,
  startEntry: EntryId | null,
  context: Context,
): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  const query = startEntry === null ? {} : { minEntryId: startEntry };
  let cursor: Parameters<Conversation['entries']>[2];

  do {
    const page = await root.entries(query, ENTRY_PAGE, cursor, context);

    entries.push(...page.items.filter((entry) => startEntry === null || entry.id > startEntry));

    cursor = page.next;
  } while (cursor !== undefined);

  return entries;
}

async function readAnswerText(root: Conversation, answer: EntryId | null): Promise<string> {
  if (answer === null) {
    return '';
  }

  const page = await root.entries(
    { minEntryId: answer, maxEntryId: answer },
    1,
    undefined,
    BACKGROUND_CONTEXT,
  );

  const [entry] = page.items;

  return entry === undefined ? '' : (readAssistantText(entry) ?? '');
}
