import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class DocumentLegalHoldDto {
  @IsBoolean()
  legalHold!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class DocumentLegalHoldReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
