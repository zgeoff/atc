import type { z } from 'zod';
import { checkSessionDescriptor } from './check-session-descriptor';
import { SESSION_DESCRIPTOR_FIELDS_SCHEMA } from './session-descriptor-fields-schema';

export const SESSION_DESCRIPTOR_SCHEMA =
  SESSION_DESCRIPTOR_FIELDS_SCHEMA.superRefine(checkSessionDescriptor);

export type SessionDescriptor = Readonly<z.output<typeof SESSION_DESCRIPTOR_SCHEMA>>;
