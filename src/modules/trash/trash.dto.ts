import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const TRASH_ENTITIES = [
  'departments',
  'buildings',
  'floors',
  'locationTypes',
  'locations',
  'users',
  'roles',
] as const;

export type TrashEntity = (typeof TRASH_ENTITIES)[number];

export class TrashQueryDto {
  @IsOptional()
  @IsIn(TRASH_ENTITIES)
  entity?: TrashEntity;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  search?: string;

  @IsOptional()
  @IsUUID()
  deletedBy?: string;

  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  limit = 10;
}

export class TrashRecordDto {
  @IsIn(TRASH_ENTITIES)
  entity!: TrashEntity;

  @IsUUID()
  id!: string;
}

export class BulkTrashDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TrashRecordDto)
  records!: TrashRecordDto[];
}
