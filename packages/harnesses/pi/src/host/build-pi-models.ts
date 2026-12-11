import type { AuthContext, MutableModels, Provider } from '@earendil-works/pi-ai';
import { defaultProviderAuthContext } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai/models';

// pi-ai reads a provider's credential from authEnv, a copy of the host's environment, so the host
// can keep the credential out of the environment its tools' commands inherit.
export function buildPiModels(
  providers: readonly Provider[],
  authEnv: Readonly<Record<string, string | undefined>>,
): MutableModels {
  const models = createModels({ authContext: buildAuthContext(authEnv) });

  for (const provider of providers) {
    models.setProvider(withoutFallbacks(provider));
  }

  return models;
}

function buildAuthContext(authEnv: Readonly<Record<string, string | undefined>>): AuthContext {
  const fallback = defaultProviderAuthContext();

  return {
    env: (name) => {
      const value = authEnv[name];
      const isSet = value !== undefined && value.trim() !== '';
      const found = isSet ? value : undefined;

      return Promise.resolve(found);
    },
    fileExists: (path) => fallback.fileExists(path),
  };
}

// pi-ai's catalog lets some Anthropic models fall back to another model on the server. The host
// turns that off, so a turn runs on the model the session names and its usage holds one model.
function withoutFallbacks(provider: Provider): Provider {
  return {
    ...provider,
    getModels: () => provider.getModels().map((model) => clearFallbacks(model)),
  };
}

type ProviderModel = ReturnType<Provider['getModels']>[number];

function clearFallbacks(model: ProviderModel): ProviderModel {
  return { ...model, compat: { ...model.compat, allowedFallbackModels: [] } };
}
