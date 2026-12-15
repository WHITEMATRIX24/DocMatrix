import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches } from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** Blank text means "clear this optional value". */
const trimToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

/**
 * Clinic-level ABDM identifiers. The exact formats are not confirmed against
 * the ABDM documentation yet, so validation only rejects clearly unsafe input
 * (letters, digits and . _ - only); tighten it once the sandbox formats are known.
 */
export class UpdateAbdmFacilityDto {
  /** Health Facility Registry (HFR) facility ID. */
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{3,50}$/, {
    message: 'HFR facility ID must be 3-50 letters, digits, "_" or "-".',
  })
  hfrFacilityId!: string;

  /** HIP ID this clinic registers with ABDM. */
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]{2,100}$/, {
    message: 'HIP ID must be 2-100 letters, digits, ".", "_" or "-".',
  })
  hipId!: string;

  /** Optional bridge ID; blank clears it. */
  @IsOptional()
  @Transform(trimToNull)
  @IsString()
  @Matches(/^[A-Za-z0-9_.-]{2,100}$/, {
    message: 'Bridge ID must be 2-100 letters, digits, ".", "_" or "-".',
  })
  bridgeId?: string | null;
}
