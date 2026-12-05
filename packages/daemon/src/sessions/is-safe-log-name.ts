// One part of a log's name. No part starts with a dot, so none is a dot segment or a hidden file.
const NAME_PART = /^[\w-][\w.-]*$/u;
const MAX_PARTS = 6;
const MAX_NAME_LENGTH = 200;

// A name that stays inside the folder it is relative to: no empty, dot or hidden part, no
// character beyond letters, digits, dot, dash and underscore, and a bounded depth and length.
export function isSafeLogName(name: string): boolean {
  const parts = name.split('/');

  return (
    name.length <= MAX_NAME_LENGTH &&
    parts.length <= MAX_PARTS &&
    parts.every((part) => NAME_PART.test(part))
  );
}
