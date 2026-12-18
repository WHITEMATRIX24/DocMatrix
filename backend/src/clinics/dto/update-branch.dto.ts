import { IsBoolean, IsNotEmpty, IsString, MaxLength, ValidateIf } from 'class-validator';
import { Transform, TransformFnParams } from 'class-transformer';

const trim = ({ value }: TransformFnParams) => typeof value === 'string' ? value.trim() : value;
const provided = (_object: unknown, value: unknown) => value !== undefined;

export class UpdateBranchDto {
  @ValidateIf(provided) @IsString() @Transform(trim) @IsNotEmpty() @MaxLength(100)
  name?: string;

  @ValidateIf(provided) @IsString() @Transform(trim) @MaxLength(250)
  address?: string;

  @ValidateIf(provided) @IsString() @Transform(trim) @MaxLength(100)
  city?: string;

  @ValidateIf(provided) @IsString() @Transform(trim) @MaxLength(100)
  state?: string;

  @ValidateIf(provided) @IsString() @Transform(trim) @MaxLength(20)
  postalCode?: string;

  @ValidateIf(provided) @IsString() @Transform(trim) @MaxLength(40)
  phone?: string;

  @ValidateIf(provided) @IsBoolean()
  isActive?: boolean;
}
