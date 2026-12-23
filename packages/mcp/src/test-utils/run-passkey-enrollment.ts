import { parsePasskeyPage } from '@zgeoff/mcp-auth/testing';
import type { buildStubAuthenticator } from '@zgeoff/mcp-auth/testing';

interface EnrollmentServer {
  readonly url: string;
  readonly origin: string;
}

export async function runPasskeyEnrollment(
  server: EnrollmentServer,
  token: string,
  authenticator: Pick<ReturnType<typeof buildStubAuthenticator>, 'create'>,
): Promise<void> {
  const asked = await fetch(`${server.url}/enroll`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }),
  });

  const page = await asked.text();

  if (asked.status !== 200) {
    throw new Error(`the enrollment token did not reach the passkey prompt: ${asked.status}`);
  }

  const ceremony = parsePasskeyPage(page);

  if (ceremony.mode !== 'create') {
    throw new Error('the enrollment page asked for a sign-in');
  }

  const registration = await authenticator.create(ceremony.options, { origin: server.origin });

  const enrolled = await fetch(`${server.url}/enroll`, {
    method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, credential: JSON.stringify(registration) }),
  });

  if (enrolled.status !== 200) {
    throw new Error(`the passkey did not enroll: ${enrolled.status} ${await enrolled.text()}`);
  }
}
