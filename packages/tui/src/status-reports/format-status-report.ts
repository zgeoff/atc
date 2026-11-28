import type { FleetRecord } from './build-fleet-records';

const ESC = '\u001B';

// The OSC 7501 sequence that sets a record, ended with ST, which every terminal accepts.
export function formatStatusReport(record: FleetRecord): string {
  const pairs = [`state=${record.state}`, 'app=atc'];

  if (record.id !== '') {
    pairs.push(`id=${record.id}`);
  }

  if (record.kind !== null) {
    pairs.push(`kind=${record.kind}`);
  }

  if (record.progress !== null) {
    pairs.push(`progress=${record.progress}`);
  }

  if (record.title !== null) {
    pairs.push(`title=${Buffer.from(record.title, 'utf8').toString('base64')}`);
  }

  if (record.message !== null) {
    pairs.push(`msg=${Buffer.from(record.message, 'utf8').toString('base64')}`);
  }

  return `${ESC}]7501;${pairs.join(':')}${ESC}\\`;
}

// The sequence that removes a record and every record under it. An empty id removes them all.
export function formatStatusClear(id: string): string {
  return `${ESC}]7501;state=clear${id === '' ? '' : `:id=${id}`}${ESC}\\`;
}
