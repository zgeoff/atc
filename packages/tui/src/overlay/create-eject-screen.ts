import type { Keymap } from '@atc/config';
import { ansi } from '@atc/core';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { ClientActor } from '../client/build-client-machine';
import type { SessionActions } from '../client/create-session-actions';
import { sendToDaemon } from '../daemon-link/send-to-daemon';
import type { RequestLinks } from '../daemon-link/send-to-daemon';
import type { SessionKey } from '../fleet/session-key';
import { drawPicker, getPickerInputWidth } from '../terminal/draw-picker';
import { buildTextField, planTextEdit, toTextField } from '../terminal/key';
import type { TextField } from '../terminal/text-field';
import { writeOut } from '../terminal/write-out';

export interface EjectScreenDeps {
  readonly service: ClientActor;
  readonly actions: SessionActions;
  readonly links: RequestLinks;
  readonly isLeaderKey: (buf: Buffer) => boolean;
  readonly keymap: Keymap;
  readonly showBase: () => void;
  readonly scheduleStatus: () => void;
}

export interface EjectScreen {
  readonly open: (key: SessionKey) => void;

  readonly findTarget: () => SessionKey | null;
  readonly render: () => void;
  readonly applyKey: (buf: Buffer) => void;
}

export function createEjectScreen(deps: EjectScreenDeps): EjectScreen {
  let target: SessionKey | null = null;
  let field: TextField = buildTextField('');

  const render = () => {
    drawPicker({
      title: 'eject: headless instruction',
      items: [],
      selected: -1,
      input: field,
      placeholder: 'continue the task autonomously',
      hint: 'instruction for the headless run · ⏎ eject · esc back',
    });

    deps.scheduleStatus();
  };

  const yankToHeadless = async (instruction: string) => {
    const key = target;

    if (key === null) {
      return;
    }

    try {
      await sendToDaemon(deps.links, key.daemon, 'session.eject', {
        session: key.id,
        ...(instruction === '' ? {} : { prompt: instruction }),
      });
    } catch (error) {
      deps.actions.recordActionFailure(key, error);
    }

    deps.service.send({ type: 'OVERLAY' });
  };

  return {
    open: (key) => {
      target = key;
      field = buildTextField('');

      writeOut(ansi.clear);
      render();
    },

    render,
    findTarget: () => target,

    applyKey: (buf) => {
      const edit = planTextEdit(buf, field, {
        isLeaderKey: deps.isLeaderKey,
        keymap: deps.keymap,
        moves: false,
        width: getPickerInputWidth(),
      });

      match(edit)
        .with({ kind: 'none' }, { kind: 'move' }, { kind: 'jump' }, () => {})
        .with({ kind: 'cancel' }, () => {
          deps.service.send({ type: 'OVERLAY' });
        })
        .with({ kind: 'leader' }, () => {
          deps.showBase();
        })
        .with({ kind: 'submit' }, (submit) => {
          field = buildTextField(submit.value);

          ignoreRejection(
            yankToHeadless(submit.value.trim()),
            'the action shows its failure in the list or as a notice',
          );
        })
        .with({ kind: 'input' }, (inputEdit) => {
          field = toTextField(inputEdit);

          render();
        })
        .exhaustive();
    },
  };
}
