import { MaxLength } from 'class-validator';
import { BoundedJson } from '../../common/bounded-json.js';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class CreateClinicalNoteDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  patientId: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  appointmentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  doctorId?: string;

  @IsOptional()
  @IsDateString()
  consultationDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  consultationType?: string; // 'INITIAL_VISIT' | 'FOLLOW_UP' | 'EMERGENCY' | 'ROUTINE_CHECKUP' | 'OTHER'

  // Section 1: Chief Complaint
  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  chiefComplaint: string;

  // Section 2: Symptoms & History
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  symptoms?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  symptomDuration?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10)
  painSeverity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  historyNotes?: string;

  // Section 3: Clinical Examination
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  extraoralFindings?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  intraoralFindings?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  toothSpecificFindings?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  periodontalFindings?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  examinationNotes?: string;

  // Section 4: Diagnosis
  @IsNotEmpty()
  @IsString()
  @MaxLength(10000)
  primaryDiagnosis: string;

  @IsOptional()
  @BoundedJson()
  additionalDiagnoses?: any;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  diagnosisNotes?: string;

  // Section 5: Treatment Performed
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  treatmentPerformed?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  treatmentToothNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  treatmentDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  materialsUsed?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  treatmentOutcome?: string;

  // Section 6: Treatment Recommendations
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  treatmentRecommendations?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  referralNotes?: string;

  // Section 7: Follow-up & Advice
  @IsOptional()
  @IsBoolean()
  followUpRequired?: boolean;

  @IsOptional()
  @IsDateString()
  followUpDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  followUpInstructions?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  patientAdvice?: string;

  // Lifecycle
  @IsOptional()
  @IsBoolean()
  isFinalized?: boolean;
}
