import { IsDateString, IsEnum, IsInt, IsOptional, IsString, Max, Min, ValidateIf } from 'class-validator';
import { Gender } from '@prisma/client';

export class UpdatePatientDto {
  @IsString()
  @IsOptional()
  firstName?: string;

  @IsString()
  @IsOptional()
  lastName?: string;

  @ValidateIf((o: UpdatePatientDto) => o.dateOfBirth !== undefined && o.dateOfBirth !== null && o.dateOfBirth !== '')
  @IsDateString({}, { message: 'Date of birth must be a valid date string (YYYY-MM-DD).' })
  @IsOptional()
  dateOfBirth?: string | null;

  @IsOptional()
  @IsInt({ message: 'Age must be a whole number.' })
  @Min(0, { message: 'Age must be at least 0.' })
  @Max(130, { message: 'Age must not exceed 130.' })
  age?: number | null;

  @IsEnum(Gender)
  @IsOptional()
  gender?: Gender;

  @IsString()
  @IsOptional()
  mobile?: string;

  @IsString()
  @IsOptional()
  countryCode?: string;

  @IsString()
  @IsOptional()
  email?: string;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  postalCode?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  emergencyName?: string;

  @IsString()
  @IsOptional()
  emergencyPhone?: string;

  @IsString()
  @IsOptional()
  relationship?: string;

  @IsOptional()
  medicalSafetyAlerts?: any;
}

