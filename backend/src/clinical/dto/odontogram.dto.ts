import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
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
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';
import { ALL_FDI_TEETH } from '../odontogram.catalog.js';

const PERIODONTAL_SITE_KEYS = new Set([
  'mb',
  'b',
  'db',
  'ml',
  'l',
  'dl',
  'mp',
  'p',
  'dp',
  'mf',
  'f',
  'df',
]);

function IsPeriodontalSiteMap(
  minVal: number,
  maxVal: number,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isPeriodontalSiteMap',
      target: object.constructor,
      propertyName,
      constraints: [minVal, maxVal],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          if (value === undefined) return true;
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            return false;
          }
          const entries = Object.entries(value as Record<string, unknown>);
          if (entries.length === 0 || entries.length > 12) return false;
          const [min, max] = args.constraints as [number, number];
          for (const [rawKey, rawNum] of entries) {
            if (rawKey === '__proto__' || rawKey === 'constructor' || rawKey === 'prototype') {
              return false;
            }
            const site = rawKey.trim().toLowerCase();
            if (!PERIODONTAL_SITE_KEYS.has(site)) return false;
            if (typeof rawNum !== 'number' || !Number.isFinite(rawNum)) return false;
            if (rawNum < min || rawNum > max) return false;
          }
          return true;
        },
        defaultMessage(args: ValidationArguments) {
          const [min, max] = args.constraints as [number, number];
          return `${args.property} must map valid periodontal sites (${Array.from(PERIODONTAL_SITE_KEYS).join(', ')}) to numbers between ${min} and ${max}.`;
        },
      },
    });
  };
}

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

  @IsDateString({}, { message: 'plannedDate must be a valid ISO-8601 date string.' })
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

  @IsDateString({}, { message: 'plannedDate must be a valid ISO-8601 date string.' })
  @IsOptional()
  plannedDate?: string;

  @IsDateString({}, { message: 'completedDate must be a valid ISO-8601 date string.' })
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
  @IsInt({ message: 'toothNumber must be a valid FDI integer tooth number.' })
  @IsIn(ALL_FDI_TEETH, { message: 'Invalid FDI tooth number.' })
  toothNumber!: number;

  @IsDefined({ message: 'pocketDepths measurements are required.' })
  @IsObject({ message: 'pocketDepths must be an object mapping periodontal sites to mm values.' })
  @IsPeriodontalSiteMap(0, 20)
  pocketDepths!: Record<string, number>;

  @IsObject({ message: 'gingivalMargins must be an object mapping periodontal sites to mm values.' })
  @IsOptional()
  @IsPeriodontalSiteMap(-15, 15)
  gingivalMargins?: Record<string, number>;

  @IsObject()
  @IsOptional()
  @IsPeriodontalSiteMap(0, 20)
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
