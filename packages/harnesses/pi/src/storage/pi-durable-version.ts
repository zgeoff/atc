import piDurablePackage from '@earendil-works/pi-durable/package.json' with { type: 'json' };

// The host and the daemon's store share one pi-durable version, which the storage hello carries.
export const PI_DURABLE_VERSION: string = piDurablePackage.version;
