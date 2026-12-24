// The protocol's own compatibility number: a daemon refuses a client on another. Raise it by one only
// for a break of the protocol since the last full release, never to follow the atc version, which a
// breaking config change raises too.
export const CONTRACT_MAJOR = 10;
