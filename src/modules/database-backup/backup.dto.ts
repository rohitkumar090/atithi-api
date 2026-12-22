import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateBackupDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  backupName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsOptional()
  @IsIn(['FULL'])
  backupType?: 'FULL';

  @IsOptional()
  @IsIn(['FULL'])
  scope?: 'FULL';

  @IsOptional()
  @IsIn(['LOCAL'])
  storageDestination?: 'LOCAL';

  @IsOptional()
  @IsBoolean()
  encryption?: boolean;
}

export class RestoreBackupDto {
  @IsString()
  @MaxLength(60)
  confirmationPhrase!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  currentPassword!: string;
}

export class CreateScheduleDto {
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @IsIn(['HOURLY_6', 'HOURLY_12', 'DAILY', 'WEEKLY', 'MONTHLY'])
  frequency!: 'HOURLY_6' | 'HOURLY_12' | 'DAILY' | 'WEEKLY' | 'MONTHLY';

  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'Execution time must use HH:mm format',
  })
  executionTime!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  timeZone!: string;

  @IsOptional()
  @IsIn(['FULL'])
  backupType?: 'FULL';

  @IsOptional()
  @IsIn(['LOCAL'])
  storageDestination?: 'LOCAL';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class UpdateScheduleDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @IsOptional()
  @IsIn(['HOURLY_6', 'HOURLY_12', 'DAILY', 'WEEKLY', 'MONTHLY'])
  frequency?: 'HOURLY_6' | 'HOURLY_12' | 'DAILY' | 'WEEKLY' | 'MONTHLY';

  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'Execution time must use HH:mm format',
  })
  executionTime?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  timeZone?: string;

  @IsOptional()
  @IsIn(['FULL'])
  backupType?: 'FULL';

  @IsOptional()
  @IsIn(['LOCAL'])
  storageDestination?: 'LOCAL';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number;

  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class UpdateRetentionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  dailyDays!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(520)
  weeklyWeeks!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  monthlyMonths!: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  protectLatestCount!: number;

  @IsBoolean()
  autoDeleteEnabled!: boolean;
}
