import { MaxLength } from 'class-validator';
import { BoundedJson } from '../../common/bounded-json.js';
import { IsDateString, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Min, Max } from 'class-validator';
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

  @IsDateString({}, { message: 'Date of birth must be a valid date string (YYYY-MM-DD).' })
  @IsOptional()
  dateOfBirth?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(130)
  age?: number | null;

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

