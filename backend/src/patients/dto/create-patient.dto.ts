import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min, ValidateIf } from 'class-validator';
import { Gender } from '@prisma/client';

export class CreatePatientDto {
  @IsString()
  @IsOptional()
  patientCode?: string;

  @IsString()
  @IsNotEmpty({ message: 'First name is required.' })
  firstName!: string;

  @IsString()
  @IsNotEmpty({ message: 'Last name is required.' })
  lastName!: string;

  @ValidateIf((o: CreatePatientDto) => (o.dateOfBirth !== undefined && o.dateOfBirth !== '') || o.age === undefined || o.age === null)
  @IsDateString({}, { message: 'Date of birth must be a valid date string (YYYY-MM-DD).' })
  @IsNotEmpty({ message: 'Date of birth or age in years is required.' })
  dateOfBirth?: string;

  @ValidateIf((o: CreatePatientDto) => (o.age !== undefined && o.age !== null) || !o.dateOfBirth)
  @Type(() => Number)
  @IsInt({ message: 'Age must be a whole number.' })
  @Min(0, { message: 'Age must be at least 0.' })
  @Max(130, { message: 'Age must not exceed 130.' })
  age?: number;

  @IsEnum(Gender, { message: 'Gender must be MALE, FEMALE, OTHER, or UNDISCLOSED.' })
  @IsOptional()
  gender?: Gender;

  @IsString()
  @IsNotEmpty({ message: 'Mobile number is required.' })
  mobile!: string;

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
