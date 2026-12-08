import { Type } from 'class-transformer';
import { IsDateString, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { BoundedJson } from '../../common/bounded-json.js';
import { Gender } from '@prisma/client';

export class CreatePatientDto {
  @IsString()
  @MaxLength(10000)
  @IsOptional()
  patientCode?: string;

  @IsString()
  @MaxLength(10000)
  @IsNotEmpty({ message: 'First name is required.' })
  firstName!: string;

  @IsString()
  @MaxLength(10000)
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
  @MaxLength(10000)
  @IsNotEmpty({ message: 'Mobile number is required.' })
  mobile!: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  countryCode?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  email?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  city?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  state?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  postalCode?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  address?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  emergencyName?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  emergencyPhone?: string;

  @IsString()
  @MaxLength(10000)
  @IsOptional()
  relationship?: string;

  @IsOptional()
  @BoundedJson()
  medicalSafetyAlerts?: any;
}
