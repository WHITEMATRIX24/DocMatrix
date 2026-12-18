import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform, TransformFnParams } from 'class-transformer';

const trim = ({ value }: TransformFnParams) => typeof value === 'string' ? value.trim() : value;

export class CreateBranchDto {
  @IsString()
  @Transform(trim)
  @IsNotEmpty({ message: 'Branch name is required.' })
  @MaxLength(100)
  name!: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(250)
  address?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(100)
  city?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(100)
  state?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(20)
  postalCode?: string;

  @IsOptional() @IsString() @Transform(trim) @MaxLength(40)
  phone?: string;
}
