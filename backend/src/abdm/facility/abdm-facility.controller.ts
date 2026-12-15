import { Body, Controller, Get, Header, Inject, Put, UseGuards } from '@nestjs/common';
import { StaffRole } from '@prisma/client';
import { CurrentUser, AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../common/guards/roles.guard.js';
import { TenantGuard } from '../../common/guards/tenant.guard.js';
import { AbdmFacilityService } from './abdm-facility.service.js';
import { UpdateAbdmFacilityDto } from './update-abdm-facility.dto.js';

/** Clinic ABDM identifiers. Clinic administrators only; always the caller's own clinic. */
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles(StaffRole.ORGANIZATION_ADMIN, StaffRole.BRANCH_ADMIN)
@Controller('clinics/my-clinic/abdm-facility')
export class AbdmFacilityController {
  constructor(@Inject(AbdmFacilityService) private readonly facilities: AbdmFacilityService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.facilities.get(user.clinicId!);
  }

  @Put()
  save(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateAbdmFacilityDto) {
    return this.facilities.save(user.clinicId!, dto, user);
  }
}
