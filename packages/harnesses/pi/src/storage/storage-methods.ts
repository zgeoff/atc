import type { Storage } from '@earendil-works/pi-durable';

// The methods of pi-durable's Storage that cross a storage connection, each with whether its last
// argument is the call's Context, which stays on each side. `commit` also takes the receive
// callback, which the client replays from the answer's receipts.
export const STORAGE_METHODS = {
  commit: true,
  mintId: false,
  conversation: true,
  scanConversations: true,
  entry: true,
  findLatestHeadMarker: true,
  scanEntries: true,
  task: true,
  scanTasks: true,
  submission: true,
  scanSubmissions: true,
  submissionByRequest: true,
  findDocument: true,
  document: true,
  scanDocuments: true,
  close: true,
} as const satisfies Record<Exclude<keyof Storage, 'publishing'>, boolean>;

export type StorageMethod = keyof typeof STORAGE_METHODS;

export function isStorageMethod(name: string): name is StorageMethod {
  return Object.hasOwn(STORAGE_METHODS, name);
}
