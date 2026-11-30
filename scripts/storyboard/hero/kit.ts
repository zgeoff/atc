import { buildSceneKit } from '@zgeoff/storyboard';
import tokens from './tokens.ts';

export const kit = buildSceneKit(tokens);

export type TokenName = Parameters<typeof kit.getColor>[0];
