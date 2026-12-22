import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class ResolveLocationQrDto {
  @IsString()
  @MinLength(10)
  @MaxLength(400)
  payload!: string;
}

export class StartDutyDto extends ResolveLocationQrDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  deviceInfo?: string;
}

export class EndDutyDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TransferDutyDto extends StartDutyDto {}

export class HandoverReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class GuardDutyListQueryDto {
  @IsOptional()
  page = 1;

  @IsOptional()
  limit = 20;

  @IsOptional()
  @IsIn(['ACTIVE', 'ENDED', 'TRANSFERRED', 'REVOKED'])
  status?: 'ACTIVE' | 'ENDED' | 'TRANSFERRED' | 'REVOKED';

  @IsOptional()
  @IsUUID()
  guardUserId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class RevokeDutySessionDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class GuardDutyAuditQueryDto {
  @IsOptional()
  page = 1;

  @IsOptional()
  limit = 20;

  @IsOptional()
  @IsUUID()
  guardUserId?: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsString()
  eventType?: string;
}

export class UpdateGuardAccessDto {
  @IsOptional()
  @IsIn(['ALL', 'SELECTED'])
  mainGateScope?: 'ALL' | 'SELECTED';

  @IsOptional()
  @IsIn(['ALL', 'SELECTED'])
  departmentGateScope?: 'ALL' | 'SELECTED';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  locationIds?: string[];
}

export class AssignGuardLocationsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  locationIds!: string[];
}

export class TemporaryGuardAccessDto {
  @IsUUID()
  locationId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @IsISO8601()
  validFrom!: string;

  @IsISO8601()
  validUntil!: string;
}
