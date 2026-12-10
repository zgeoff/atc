// Only a value with this prefix takes pi-ai's OAuth path; it sends any other as an API key.
const SUBSCRIPTION_TOKEN_PREFIX = 'sk-ant-oat';

// The variable pi-ai reads the model's provider's credential from; null for a provider whose
// credential atc doesn't supply.
export function pickCredentialVariable(model: string, value: string): string | null {
  const [provider] = model.split('/');

  if (provider === 'anthropic') {
    return value.startsWith(SUBSCRIPTION_TOKEN_PREFIX)
      ? 'ANTHROPIC_OAUTH_TOKEN'
      : 'ANTHROPIC_API_KEY';
  }

  return provider === 'openai' ? 'OPENAI_API_KEY' : null;
}
