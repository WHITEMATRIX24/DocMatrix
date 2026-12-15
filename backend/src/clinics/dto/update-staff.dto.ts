import { IsBoolean, IsEnum, IsOptional, Matches, ValidateIf, IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { StaffRole } from '@prisma/client';

export class UpdateStaffDto {
  @IsString()
  @ValidateIf((_object, value) => value !== undefined)
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsNotEmpty()
  @MaxLength(150)
  fullName?: string;

  @IsEnum(StaffRole, { message: 'Invalid staff role provided.' })
  @ValidateIf((_object, value) => value !== undefined)
  role?: StaffRole;

  @IsString()
  @ValidateIf((_object, value) => value !== undefined)
  @MaxLength(40)
  phone?: string;

  @IsBoolean()
  @ValidateIf((_object, value) => value !== undefined)
  isActive?: boolean;

  /**
   * ABDM Healthcare Professionals Registry (HPR) ID. Omit to leave unchanged;
   * blank or null clears it. Only DOCTOR, ORGANIZATION_ADMIN and BRANCH_ADMIN
   * accounts may hold one. The exact HPR format is not confirmed yet, so only
   * clearly unsafe characters are rejected.
   */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value))
  @IsString()
  @Matches(/^[A-Za-z0-9@._-]{3,100}$/, {
    message: 'HPR ID must be 3-100 letters, digits, "@", ".", "_" or "-".',
  })
  hprId?: string | null;
}
