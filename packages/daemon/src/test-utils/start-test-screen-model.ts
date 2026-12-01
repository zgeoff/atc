import { registerTestCleanup } from '@zgeoff/testing';
import { createScreenModel } from '../sessions/create-screen-model';

export function startTestScreenModel(cols: number, rows: number) {
  const model = createScreenModel(cols, rows);

  registerTestCleanup(() => {
    model.stop();
  });

  return model;
}
