import { defineScene } from '@zgeoff/storyboard';
import { Backdrop } from './backdrop.tsx';
import { buildBowedPath } from './build-bowed-path.ts';
import { buildInbox } from './build-inbox.tsx';
import {
  BEACON,
  BUILDER_API,
  BUILDER_UI,
  BUILDER_UI_TOP,
  INBOX,
  INBOX_FIRST_ROW_Y,
  INBOX_FOOT,
} from './constants.ts';
import { getTopOf } from './get-top-of.ts';
import { Islands } from './islands.tsx';
import { kit } from './kit.ts';
import { SceneDefs } from './scene-defs.tsx';

const orchestrator = kit.buildTerminal({
  title: 'orchestrator · laptop',
  box: { x: 24, y: 102, width: 300 },
  status: 'ready',
});

const builderAPI = kit.buildTerminal({
  title: 'builder-api · impz',
  box: { x: 724, y: 132, width: 256 },
  status: { text: 'working', tone: 'teal' },
  lines: ['› /orders API'],
});

const builderUI = kit.buildTerminal({
  title: 'builder-ui · sprites',
  box: { x: 470, y: 448, width: 274 },
  opens: 'spawnLanded',
  status: { text: 'starting', tone: 'violet' },
});

const inbox = buildInbox(undefined);

// A text that two terminals show is written once.
const ask = '/orders shape?';
const answer = '[{ id, total }]';

// An event rises from builder-ui through the beacon into the inbox, and a clearance comes back.
const eventStops = [BUILDER_UI_TOP, BEACON, INBOX_FOOT];
const clearanceStops = [INBOX_FOOT, BEACON, BUILDER_UI_TOP];

// Work moves directly between the islands and never touches the tower.
const uiLid = getTopOf(BUILDER_UI);
const apiLid = getTopOf(BUILDER_API);

const askPath = buildBowedPath(
  { x: uiLid.x + 6, y: uiLid.y },
  { x: apiLid.x - 4, y: apiLid.y },
  -14,
);

const answerPath = buildBowedPath(
  { x: apiLid.x - 6, y: apiLid.y + 4 },
  { x: uiLid.x + 10, y: uiLid.y + 4 },
  -6,
);

const gateRow = { x: INBOX.x + 146, y: INBOX_FIRST_ROW_Y };

export default defineScene({
  out: 'docs/assets/hero',
  stageS: 6,
  card: { width: 1000, height: 620, cornerRadius: 12 },
  description:
    'An animated diagram of atc. You ask an orchestrator on your laptop for an orders page, and it spawns builder-ui on a sprite. builder-ui asks builder-api, on an imp microVM, what the API returns. When builder-ui needs approval to deploy, the request rises through the atc gateway into your inbox. You clear it, and builder-ui deploys a preview.',
  styles: {
    face: {
      fill: kit.getColor('white'),
      'fill-opacity': 0.92,
      'font-size': 12.5,
      'font-weight': 700,
      'letter-spacing': '.14em',
    },
    facesub: {
      fill: kit.getColor('white'),
      'fill-opacity': 0.62,
      'font-size': 11,
      'letter-spacing': '.03em',
    },
    name: { fill: kit.getColor('text'), 'font-size': 12.5, 'font-weight': 700 },
    status: { 'font-size': 11 },
    row: { fill: kit.getColor('text'), 'font-size': 12 },
    rowev: { 'font-size': 12 },
  },
  render: () => (
    <>
      <SceneDefs />
      <Backdrop />
      <Islands />
      {orchestrator}
      {builderAPI}
      {builderUI}
      {inbox}

      <kit.Stage caption="You ask your orchestrator for an orders page.">
        <kit.Type id="prompt" on={orchestrator} typing={{ steps: 3 }} sends={{ steps: 4 }}>
          build the orders page on a sprite
        </kit.Type>
        <kit.Status on={orchestrator} at="prompt.sent">
          thinking
        </kit.Status>
        <kit.Beat id="reply">
          <kit.Line on={orchestrator}>On it.</kit.Line>
          <kit.Status on={orchestrator} tone="teal">
            working
          </kit.Status>
        </kit.Beat>
      </kit.Stage>

      <kit.Stage caption="It spawns a builder on another machine.">
        <kit.Beat id="spawnLine">
          <kit.Line on={orchestrator} tone="violet" head="• spawn builder-ui:">
            {''}
          </kit.Line>
        </kit.Beat>
        <kit.Beat id="spawnTask">
          <kit.Line on={orchestrator} tone="violet" head={'\u00A0\u00A0'}>
            build the orders UI
          </kit.Line>
          <kit.Status on={orchestrator} tone="violet">
            spawning
          </kit.Status>
        </kit.Beat>
        <kit.Beat id="spawnLanded" focus={builderUI}>
          <kit.Status on={orchestrator} tone="teal">
            working
          </kit.Status>
        </kit.Beat>
        <kit.Line id="uiLine" on={builderUI}>
          › build the orders UI
        </kit.Line>
        <kit.Status on={builderUI} at="uiLine" tone="teal">
          working
        </kit.Status>
        <kit.Beat id="ev1" focus={inbox}>
          <kit.Pulse stops={eventStops} tone="violet" />
        </kit.Beat>
      </kit.Stage>

      <kit.Stage caption="Agents talk to each other directly.">
        <kit.Beat id="askLine">
          <kit.Line on={builderUI} head="→ builder-api: " tone="blue">
            {ask}
          </kit.Line>
          <kit.Status on={builderUI} tone="blue">
            asking
          </kit.Status>
        </kit.Beat>
        <kit.Beat id="askLanded">
          <kit.Flight path={askPath} tone="blue" />
          <kit.Line on={builderAPI} head="← builder-ui: " tone="blue">
            {ask}
          </kit.Line>
          <kit.Status on={builderAPI}>thinking</kit.Status>
        </kit.Beat>
        <kit.Line id="answerLine" on={builderAPI} head="→ builder-ui: " tone="blue">
          {answer}
        </kit.Line>
        <kit.Status on={builderAPI} at="answerLine" tone="teal">
          working
        </kit.Status>
        <kit.Beat id="answerLanded">
          <kit.Flight path={answerPath} tone="blue" />
          <kit.Line on={builderUI} head="← builder-api: " tone="blue">
            {answer}
          </kit.Line>
          <kit.Status on={builderUI} tone="teal">
            working
          </kit.Status>
        </kit.Beat>
      </kit.Stage>

      <kit.Stage caption="A request for you lands in your inbox.">
        <kit.Beat id="need">
          <kit.Status on={builderUI} tone="amber" read>
            needs you
          </kit.Status>
          <kit.Alert on={builderUI} tone="amber" until="clear" />
        </kit.Beat>
        <kit.Beat id="needLanded" focus={inbox}>
          <kit.Pulse stops={eventStops} tone="amber" />
        </kit.Beat>
      </kit.Stage>

      <kit.Stage caption="You clear it there, whichever agent asked.">
        <kit.Beat id="clear">
          <kit.Cursor
            from={{ x: 982, y: INBOX.y + 30 }}
            target={{ x: gateRow.x + 4, y: gateRow.y + 2 }}
            glide={{ steps: 2 }}
            leaves="clear"
          />
          <kit.Stamp point={gateRow} tone="green" until="result">
            CLEARED
          </kit.Stamp>
        </kit.Beat>
        <kit.Beat id="cleared">
          <kit.Pulse stops={clearanceStops} tone="green" />
          <kit.Status on={builderUI} tone="green">
            cleared
          </kit.Status>
        </kit.Beat>
      </kit.Stage>

      <kit.Stage caption="The builder deploys and carries on.">
        <kit.Beat id="deploy">
          <kit.Line on={builderUI} tone="green">
            • deploy preview
          </kit.Line>
          <kit.Status on={builderUI} tone="teal">
            working
          </kit.Status>
        </kit.Beat>
        <kit.Line id="result" on={builderUI} tone="green">
          ✓ preview live
        </kit.Line>
        <kit.Beat id="ev3" focus={inbox}>
          <kit.Pulse stops={eventStops} tone="green" />
        </kit.Beat>
      </kit.Stage>
    </>
  ),
});
