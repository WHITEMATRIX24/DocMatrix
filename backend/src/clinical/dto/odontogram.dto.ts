import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ALL_FDI_TEETH } from '../odontogram.catalog.js';

export class UpsertOdontogramDto {
  @IsString()
  @IsOptional()
  @IsIn(['PERMANENT', 'PRIMARY', 'MIXED'])
  dentitionType?: 'PERMANENT' | 'PRIMARY' | 'MIXED';

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;

  @IsBoolean()
  @IsOptional()
  markExamined?: boolean;
}

export class AddOdontogramConditionDto {
  @IsInt()
  @IsIn(ALL_FDI_TEETH, { message: 'Invalid FDI tooth number.' })
  toothNumber!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  conditionCode!: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  conditionName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  category?: string;

  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  surfaces?: string[];

  @IsString()
  @IsOptional()
  @IsIn(['EXISTING', 'PLANNED', 'COMPLETED'])
  clinicalState?: 'EXISTING' | 'PLANNED' | 'COMPLETED';

  @IsString()
  @IsOptional()
  @MaxLength(40)
  severity?: string;

  @IsString()
  @IsOptional()
  @MaxLength(20)
  colorHex?: string;

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;

  @IsString()
  @IsOptional()
  appointmentId?: string;
}

export class UpdateOdontogramConditionDto {
  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  surfaces?: string[];

  @IsString()
  @IsOptional()
  @IsIn(['EXISTING', 'PLANNED', 'COMPLETED'])
  clinicalState?: 'EXISTING' | 'PLANNED' | 'COMPLETED';

  @IsString()
  @IsOptional()
  @IsIn(['ACTIVE', 'RESOLVED', 'ARCHIVED'])
  status?: 'ACTIVE' | 'RESOLVED' | 'ARCHIVED';

  @IsString()
  @IsOptional()
  @MaxLength(40)
  severity?: string;

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;

  @IsString()
  @IsOptional()
  appointmentId?: string;
}

export class AddOdontogramTreatmentDto {
  @IsInt()
  @IsIn(ALL_FDI_TEETH, { message: 'Invalid FDI tooth number.' })
  toothNumber!: number;

  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  surfaces?: string[];

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  procedureName!: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  procedureCode?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  category?: string;

  @IsString()
  @IsOptional()
  @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

  @IsNumber()
  @IsOptional()
  @Min(0)
  estimatedCost?: number;

  @IsString()
  @IsOptional()
  plannedDate?: string;

  @IsString()
  @IsOptional()
  treatmentPlanId?: string;

  @IsString()
  @IsOptional()
  appointmentId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;
}

export class UpdateOdontogramTreatmentDto {
  @IsString()
  @IsOptional()
  @IsIn(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'])
  treatmentStatus?: 'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

  @IsArray()
  @IsOptional()
  @IsString({ each: true })
  surfaces?: string[];

  @IsString()
  @IsOptional()
  @IsIn(['LOW', 'MEDIUM', 'HIGH', 'URGENT'])
  priority?: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';

  @IsNumber()
  @IsOptional()
  @Min(0)
  estimatedCost?: number;

  @IsString()
  @IsOptional()
  plannedDate?: string;

  @IsString()
  @IsOptional()
  completedDate?: string;

  @IsString()
  @IsOptional()
  appointmentId?: string | null;

  @IsString()
  @IsOptional()
  invoiceId?: string | null;

  @IsString()
  @IsOptional()
  @MaxLength(5000)
  notes?: string;

  /**
   * Optional condition code to apply on the tooth chart when explicitly completing a procedure
   * (e.g., 'FILLING', 'CROWN', 'RCT', 'EXTRACTED', 'IMPLANT').
   */
  @IsString()
  @IsOptional()
  @MaxLength(80)
  resultingConditionCode?: string;
}

export class SavePeriodontalEntryDto {
  @IsInt()
  @IsIn(ALL_FDI_TEETH, { message: 'Invalid FDI tooth number.' })
  toothNumber!: number;

  @IsObject()
  @IsOptional()
  pocketDepths?: Record<string, number>;

  @IsObject()
  @IsOptional()
  gingivalMargins?: Record<string, number>;

  @IsObject()
  @IsOptional()
  cal?: Record<string, number>;

  @IsBoolean()
  @IsOptional()
  bleedingOnProbing?: boolean;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(20)
  recession?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(3)
  mobility?: number;

  @IsInt()
  @IsOptional()
  @Min(0)
  @Max(3)
  furcation?: number;

  @IsBoolean()
  @IsOptional()
  plaque?: boolean;

  @IsBoolean()
  @IsOptional()
  calculus?: boolean;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  notes?: string;
}
