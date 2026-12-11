import type { AgentEntry } from '@atc/config';
import type { SpawnOverrides } from '@atc/plugin-api';
import { AtcError } from '@atcx/contract/light';

// pi-ai's provider that signs in to a ChatGPT plan, which sends no request with a plain key.
const CHATGPT_PROVIDER = 'openai-codex';

// Without overrides, whether the entry can spawn at all; a spawn needs a model, since pi has no
// default.
export function findPiSpawnRefusal(
  entry: Pick<AgentEntry, 'id' | 'auth' | 'apiKeyHelper'>,
  overrides: SpawnOverrides | undefined,
): AtcError | null {
  // A pi host takes no credential from a broker, so an entry that signs in only through `auth` has
  // no key on any target.
  if (entry.auth !== undefined && entry.apiKeyHelper === undefined) {
    return new AtcError(
      'auth_target_unsupported',
      `agent '${entry.id}' takes its key only from a credential broker through auth, and a pi session takes no key from a broker: set apiKeyHelper on the entry`,
      { agent: entry.id, problem: 'broker_required' },
    );
  }

  if (overrides === undefined) {
    return null;
  }

  const model = overrides.model;

  if (model === undefined) {
    return new AtcError(
      'bad_args',
      "a pi session needs a model, as '<provider>/<model id>' in the spawn or the agent entry",
    );
  }

  const [provider, ...modelParts] = model.split('/');

  if (provider === undefined || provider === '' || modelParts.join('/') === '') {
    return new AtcError(
      'bad_args',
      `model '${model}' must be '<provider>/<model id>', such as anthropic/claude-opus-5-5`,
    );
  }

  if (provider === CHATGPT_PROVIDER) {
    return new AtcError(
      'unsupported_operation',
      `pi takes no model from ${CHATGPT_PROVIDER}, which signs in to a ChatGPT plan: use an anthropic or openai model`,
    );
  }

  return null;
}
