import { IsInt, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class AdjustStockDto {
  @IsNotEmpty()
  @IsString()
  itemId!: string;

  @IsNotEmpty()
  @IsString()
  batchNumber!: string;

  @IsInt()
  adjustmentAmount!: number; // can be positive (+50) or negative (-20)

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

