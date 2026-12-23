import { afterEach } from 'bun:test';
import { createTestNetwork } from '@zgeoff/testing/fetch';
import { createFakeGitHub } from '@zgeoff/testing/github';

export const github = createFakeGitHub();
createTestNetwork({ handlers: github.handlers });
afterEach(github.reset);
