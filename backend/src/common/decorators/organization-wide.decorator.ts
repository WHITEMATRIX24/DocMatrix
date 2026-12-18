import { SetMetadata } from '@nestjs/common';

export const ORGANIZATION_WIDE_KEY = 'docmatrix.organizationWide';

/**
 * Marks an endpoint that acts on the whole organization. TenantGuard refuses it
 * to Branch Admins once their clinic has more than one active branch; single-branch
 * clinics keep their existing permissions.
 */
export const OrganizationWide = () => SetMetadata(ORGANIZATION_WIDE_KEY, true);
