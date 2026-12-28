import { IsNotEmpty, IsNumber, IsOptional, IsString, IsInt, MaxLength, Min, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';

class OpeningBatchDto {
  @IsString() @IsNotEmpty() batchNumber!: string;
  @IsString() @IsNotEmpty() expiryDate!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsOptional() @IsString() location?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
export class CreateItemDto {
  @IsOptional() @ValidateNested() @Type(() => OpeningBatchDto) initialBatch?: OpeningBatchDto;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, '').toUpperCase() : value,
  )
  @IsNotEmpty({ message: 'SKU is required.' })
  @IsString()
  @MaxLength(64)
  sku!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @IsString()
  name!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @IsString()
  category!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsNotEmpty()
  @IsString()
  unit!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  totalStock?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderLevel?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  costPerUnit?: number;
}

