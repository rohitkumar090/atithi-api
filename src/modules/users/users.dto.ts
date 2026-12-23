import {
  ArrayMaxSize,
  IsArray,
  ArrayUnique,
  IsEmail,
  IsIn,
  Matches,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateUserDto {
  @IsString()
  @MinLength(2)
  @Matches(/^\p{L}+(?: \p{L}+)*$/u, {
    message: 'Full name must contain only letters and spaces',
  })
  fullName!: string;

  @IsEmail()
  email!: string;

  @IsIn(['ADMINISTRATION', 'NON_ADMINISTRATION'])
  userType!: 'ADMINISTRATION' | 'NON_ADMINISTRATION';

  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/, { message: 'Phone must contain exactly 10 digits' })
  phone?: string;

  @IsOptional()
  @IsString()
  employeeCode?: string;

  @IsOptional()
  @IsString()
  designation?: string;

  @IsArray()
  @IsString({ each: true })
  roleIds!: string[];
}

export class UpdateUserDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @Matches(/^\p{L}+(?: \p{L}+)*$/u, {
    message: 'Full name must contain only letters and spaces',
  })
  fullName?: string;

  @IsOptional()
  @IsIn(['ADMINISTRATION', 'NON_ADMINISTRATION'])
  userType?: 'ADMINISTRATION' | 'NON_ADMINISTRATION';

  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/, { message: 'Phone must contain exactly 10 digits' })
  phone?: string;

  @IsOptional()
  @IsString()
  employeeCode?: string;

  @IsOptional()
  @IsString()
  designation?: string;
}

export class AssignRolesDto {
  @IsArray()
  @IsString({ each: true })
  roleIds!: string[];
}

export class AssignLocationsDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  locationIds!: string[];
}

export class AdminChangePasswordDto {
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}
