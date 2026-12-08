// Drives pi-durable 1.8.0 on SQLite storage with pi-ai's faux provider, under Bun, and prints NDJSON.
// Usage: bun pi-probe.ts <node_modules> <mode> <store> [tag]
// Modes:
//   start <store> <tool>   submit one input whose first model reply calls <tool> (slow or slow-safe),
//                          which writes a marker and sleeps; the caller kills the process mid-call
//   reopen <store>         reopen, resume, and wait for the input start submitted
//   ask <store> <text>     submit one more input on the root conversation and wait for its answer
//   hold <store>           open as a writer and stay open, running a slow tool, until killed
//   readonly <store>       open the Harness with readOnly, read the root, and try a submit
//   readonly-file <store>  the same, with the SQLite file opened read-only too
//   snapshot <store> <to>  VACUUM INTO <to> through bun:sqlite while nothing holds the store open
//   dump <store>           print the entries and the run's live state, through bun:sqlite read-only
import { Database } from 'bun:sqlite';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const [modules, mode, store, extra] = process.argv.slice(2);

if (modules === undefined || mode === undefined || store === undefined) {
  throw new Error('usage: bun pi-probe.ts <node_modules> <mode> <store> [arg]');
}

const pkg = (path: string): Promise<Record<string, any>> =>
  import(join(modules, '@earendil-works', path));

function writeLine(record: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ mode, ...record })}\n`);
}

if (mode === 'snapshot') {
  if (extra === undefined) throw new Error('snapshot needs a target path');

  const database = new Database(store);

  database.exec(`VACUUM INTO '${extra.replaceAll("'", "''")}'`);
  database.close();

  const copy = new Database(extra, { readonly: true });

  const mode = copy.query('PRAGMA journal_mode').get();
  const check = copy.query('PRAGMA integrity_check').get();

  copy.close();

  writeLine({ snapshot: 'written', journalMode: mode, integrity: check });

  process.exit(0);
}

if (mode === 'dump') {
  const database = new Database(store, { readonly: true });

  const entries = database.query('SELECT record FROM entries ORDER BY commit_seq').all() as {
    record: string;
  }[];

  for (const row of entries) {
    const record = JSON.parse(row.record);

    writeLine({
      entry: record.kind ?? record.type,
      content: JSON.stringify(record.content ?? record.data ?? record).slice(0, 240),
    });
  }

  const tasks = database.query('SELECT kind, record FROM tasks').all() as {
    kind: string;
    record: string;
  }[];

  for (const row of tasks) {
    const record = JSON.parse(row.record);

    writeLine({
      task: row.kind,
      status: record.status ?? record.state?.status,
      restarts: record.restarts,
    });
  }

  database.close();
  process.exit(0);
}

const { Harness, createRegistry, defineExtension, defineTool } = await pkg(
  'pi-durable/dist/index.js',
);

const { openNodeSqliteStorage } = await pkg('pi-durable/dist/storage/sqlite/node.js');
const { createModels } = await pkg('pi-ai/dist/models.js');

const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await pkg(
  'pi-ai/dist/providers/faux.js',
);

const { BACKGROUND_CONTEXT } = await pkg('chord/dist/context/index.js');
const { obj, str } = await pkg('pi-schema/dist/index.js');

const context = BACKGROUND_CONTEXT;
const marker = `${store}.tool-runs`;

const makeSlowTool = (name: string, replay: 'safe' | undefined) =>
  defineTool({
    name,
    description: 'Writes a marker, then sleeps a long time',
    parameters: obj({ note: str() }),
    ...(replay === undefined ? {} : { replay }),
    execute: async () => {
      appendFileSync(marker, `${name} ran in pid ${process.pid}\n`);
      writeLine({ tool: name, started: process.pid });

      if (process.env.PI_PROBE_FAST === '1')
        return { output: [{ type: 'text', text: `${name} finished fast` }] };

      await Bun.sleep(600_000);

      return { output: [{ type: 'text', text: `${name} finished` }] };
    },
  });

const registry = createRegistry();

registry.install(
  defineExtension({
    name: 'probe',
    tools: [makeSlowTool('slow', undefined), makeSlowTool('slow-safe', 'safe')],
  }),
);

const faux = fauxProvider();
const models = createModels();

models.setProvider(faux.provider);

const reports: unknown[] = [];
// readonly opens the storage as the README says, writable, under a read-only Harness;
// readonly-file also opens the SQLite file itself read-only.
const readOnly = mode === 'readonly' || mode === 'readonly-file';
let storage;

try {
  storage = await openNodeSqliteStorage(
    store,
    mode === 'readonly-file' ? { mode: 'read-only' } : {},
  );
} catch (error) {
  writeLine({ storageOpenThrew: String(error).slice(0, 200) });

  process.exit(0);
}

const harness = await Harness.open(
  storage,
  {
    models,
    registry,
    readOnly,
    onReport: (report: { kind: string; reason?: string }) =>
      reports.push({ kind: report.kind, reason: report.reason }),
  },
  context,
);

const model = { provider: 'faux', modelId: 'faux-1' };

try {
  if (mode === 'start') {
    const tool = extra ?? 'slow';

    faux.setResponses([
      fauxAssistantMessage(fauxToolCall(tool, { note: 'first' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('answered after the tool'),
    ]);

    const root = await harness.root(context, { agent: { model } });

    const submission = await root.submit(
      { type: 'input', content: 'Run the tool.', requestId: 'turn-1' },
      context,
    );

    writeLine({ submitted: submission.id, pid: process.pid });

    await submission.wait(context);

    writeLine({ unexpected: 'start finished without a kill' });
  } else if (mode === 'reopen') {
    faux.setResponses([
      fauxAssistantMessage('recovered answer'),
      fauxAssistantMessage('spare answer'),
    ]);

    const root = await harness.root(context, { agent: { model } });

    const submission = await root.submit(
      { type: 'input', content: 'Run the tool.', requestId: 'turn-1' },
      context,
    );

    harness.resume();

    const settled = await submission.wait(context);

    writeLine({
      settled: settled.status,
      reason: settled.reason,
      answer: JSON.stringify(settled.answer ?? null).slice(0, 200),
      fauxCalls: faux.state.callCount,
    });
  } else if (mode === 'ask') {
    faux.setResponses([fauxAssistantMessage(`answer to ${extra ?? 'a question'}`)]);

    const root = await harness.root(context, { agent: { model } });

    const submission = await root.submit(
      { type: 'input', content: extra ?? 'A question.', requestId: `ask-${Date.now()}` },
      context,
    );

    const settled = await submission.wait(context);

    writeLine({ settled: settled.status, reason: settled.reason, fauxCalls: faux.state.callCount });
  } else if (mode === 'hold') {
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('slow', { note: 'held' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('held answer'),
    ]);

    const root = await harness.root(context, { agent: { model } });

    const submission = await root.submit(
      { type: 'input', content: 'Hold.', requestId: `hold-${process.pid}` },
      context,
    );

    writeLine({ holding: submission.id, pid: process.pid });

    await submission.wait(context);
  } else if (readOnly) {
    const root = await harness.root(context);

    writeLine({ readonlyRoot: root?.id ?? null });

    try {
      await root.submit(
        { type: 'input', content: 'Should fail.', requestId: 'readonly-1' },
        context,
      );

      writeLine({ readonlySubmit: 'accepted' });
    } catch (error) {
      writeLine({ readonlySubmit: 'rejected', error: String(error).slice(0, 200) });
    }
  }
} catch (error) {
  writeLine({ threw: String(error).slice(0, 300) });
} finally {
  writeLine({
    reports,
    usage: JSON.stringify(await harness.usage(context).catch(() => null)).slice(0, 300),
  });

  await harness
    .close(context)
    .catch((error: unknown) => writeLine({ closeThrew: String(error).slice(0, 200) }));
}

process.exit(0);
