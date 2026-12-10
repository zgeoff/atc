import type { MutableModels, Provider } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai/models';

// pi-ai's catalog lets some Anthropic models fall back to another model on the server. The host
// turns that off, so a turn runs on the model the session names and its usage holds one model.
export function buildPiModels(providers: readonly Provider[]): MutableModels {
  const models = createModels();

  for (const provider of providers) {
    models.setProvider(withoutFallbacks(provider));
  }

  return models;
}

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
