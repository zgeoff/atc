import type { z } from 'zod';
import type { SESSION_DESCRIPTOR_FIELDS_SCHEMA } from './session-descriptor-fields-schema';

type DescriptorFields = z.output<typeof SESSION_DESCRIPTOR_FIELDS_SCHEMA>;

export function checkSessionDescriptor(
  descriptor: Pick<DescriptorFields, 'state' | 'blockedKind' | 'progress'>,
  ctx: z.RefinementCtx,
): void {
  if (descriptor.blockedKind !== undefined && descriptor.state !== 'blocked') {
    ctx.addIssue({
      code: 'custom',
      message: 'blockedKind belongs to a blocked session',
      path: ['blockedKind'],
    });
  }

  if (
    descriptor.progress !== undefined &&
    descriptor.state !== 'working' &&
    descriptor.state !== 'blocked'
  ) {
    ctx.addIssue({
      code: 'custom',
      message: 'progress belongs to a working or blocked session',
      path: ['progress'],
    });
  }
}
