import { MaxLength } from 'class-validator';
import { BoundedJson } from '../../common/bounded-json.js';
import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export enum DentalReportType {
  CLINICAL_SUMMARY = 'CLINICAL_SUMMARY',
  CONSULTATION = 'CONSULTATION',
  TREATMENT = 'TREATMENT',
  EXAMINATION = 'EXAMINATION',
  PROGRESS = 'PROGRESS',
  REFERRAL = 'REFERRAL',
}

export class GenerateDentalReportDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  patientId: string;

  @IsNotEmpty()
  @IsEnum(DentalReportType)
  reportType: DentalReportType;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  consultationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  startDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  endDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  referralSpecialty?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  referralReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  referralDoctor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  referralClinic?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  customNotes?: string;
}

export class SaveDentalReportDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  patientId: string;

  @IsNotEmpty()
  @IsEnum(DentalReportType)
  reportType: DentalReportType;

  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  title: string;

  @IsNotEmpty()
  @BoundedJson()
  content: any;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  doctorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  consultationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  notes?: string;
}
