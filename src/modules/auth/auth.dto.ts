import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(8)
  password!: string;

  @IsOptional()
  @IsBoolean()
  rememberMe?: boolean;
}

export class EmailDto {
  @IsEmail()
  email!: string;
}

export class TokenPasswordDto {
  @IsString()
  token!: string;

  @IsString()
  @MinLength(8)
  password!: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(8)
  currentPassword!: string;

  @IsString()
  @MinLength(8)
  newPassword!: string;
}

export class UpdateSelfProfileDto {
  @IsString()
  @MinLength(2)
  @Matches(/^\p{L}+(?: \p{L}+)*$/u, {
    message: 'Full name must contain only letters and spaces',
  })
  fullName!: string;
}
