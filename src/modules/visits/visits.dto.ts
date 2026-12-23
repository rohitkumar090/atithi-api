import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
  ValidateIf,
} from 'class-validator';

export const ARRIVAL_MODES = [
  'WALKING',
  'TWO_WHEELER',
  'FOUR_WHEELER',
  'PUBLIC_TRANSPORT',
  'OTHER',
] as const;

export const VISITOR_ID_TYPES = ['AADHAAR', 'PAN', 'PASSPORT'] as const;

export const VISIT_LIST_STATUSES = [
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'CHECKED_IN',
  'INSIDE_DEPARTMENT',
  'MEETING_IN_PROGRESS',
  'OVERSTAY',
  'DEPARTMENT_EXITED',
  'COMPLETED',
  'EXPIRED',
  'CANCELLED',
] as const;

export class VisitListQueryDto {
  @IsOptional()
  page = 1;

  @IsOptional()
  limit = 10;

  @IsOptional()
  @IsString()
  search = '';

  @IsOptional()
  @IsIn(VISIT_LIST_STATUSES)
  status?: (typeof VISIT_LIST_STATUSES)[number];

  /** `host` narrows the list to visits this user hosts. */
  @IsOptional()
  @IsIn(['all', 'host', 'gate', 'department'])
  scope?: 'all' | 'host' | 'gate' | 'department';

  @IsOptional()
  @IsUUID('4')
  visitId?: string;

  @IsOptional()
  @IsIn(['ORDINARY', 'LONG', 'SHORT'])
  visitType?: 'ORDINARY' | 'LONG' | 'SHORT';

  @IsOptional()
  @IsUUID('4')
  departmentId?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  preVisit?: 'true' | 'false';

  @IsOptional()
  @IsIn(['today'])
  date?: 'today';
}

export class UserGateAttendanceQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 10;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search = '';

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  attendanceDate?: string;
}

export class CreateVisitDto {
  @IsOptional()
  @IsUUID()
  mainGateLocationId?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(180)
  visitorName!: string;

  @IsEmail()
  @MaxLength(254)
  visitorEmail!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(30)
  visitorPhone!: string;

  @IsOptional()
  @IsIn(VISITOR_ID_TYPES)
  visitorIdType?: (typeof VISITOR_ID_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  visitorIdNumber?: string;

  @IsUUID()
  hostUserId!: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsUUID()
  destinationLocationId!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  purpose!: string;

  @IsOptional()
  @IsIn(['ORDINARY', 'LONG'])
  visitType: 'ORDINARY' | 'LONG' = 'ORDINARY';

  @ValidateIf((dto: CreateVisitDto) => dto.visitType === 'LONG')
  @IsISO8601()
  stayStartAt?: string;

  @ValidateIf((dto: CreateVisitDto) => dto.visitType === 'LONG')
  @IsISO8601()
  stayEndAt?: string;

  @IsOptional()
  @IsUUID()
  stayLocationId?: string;

  @IsOptional()
  @IsISO8601()
  expectedDepartureAt?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  belongingsCount?: number;

  @IsIn(ARRIVAL_MODES)
  arrivalMode!: (typeof ARRIVAL_MODES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(180)
  arrivalModeNote?: string;

  /** Registration number, required for two and four wheeler arrivals. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNumber?: string;
}

export class CreateShortVisitDto {
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  visitorName!: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  visitorEmail?: string;

  @IsString()
  @MinLength(6)
  @MaxLength(30)
  visitorPhone!: string;

  @IsIn(['FACULTY_STAFF', 'STUDENT'])
  deliveryFor!: 'FACULTY_STAFF' | 'STUDENT';

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'FACULTY_STAFF')
  @IsUUID()
  hostUserId?: string;

  @IsUUID()
  departmentId!: string;

  @IsUUID()
  destinationLocationId!: string;

  @IsIn([
    'DELIVERY',
    'PERSONAL_VISIT',
    'OFFICIAL_WORK',
    'MEETING',
    'STUDENT_VISIT',
    'OTHER',
  ])
  shortVisitPurpose!: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.shortVisitPurpose === 'OTHER')
  @IsString()
  @MinLength(3)
  @MaxLength(180)
  purposeOther?: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'STUDENT')
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  studentName?: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'STUDENT')
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  studentPhone?: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'STUDENT')
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  degreeSemester?: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'STUDENT')
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  hostelNumber?: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.deliveryFor === 'STUDENT')
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  roomNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  itemType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  companyPlatform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  itemDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;

  @IsIn(['PHONE_CALL', 'MESSAGE', 'EMAIL', 'OTHER'])
  approvalMedium!: string;

  @ValidateIf((dto: CreateShortVisitDto) => dto.approvalMedium === 'OTHER')
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  approvalNote?: string;

  @IsIn(ARRIVAL_MODES)
  arrivalMode!: (typeof ARRIVAL_MODES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(180)
  arrivalModeNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNumber?: string;

  @IsOptional()
  @IsUUID()
  mainGateLocationId?: string;
}

export class CheckInDto {
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  proceedWithoutPhoto = false;

  @IsOptional()
  @IsIn(ARRIVAL_MODES)
  arrivalMode?: (typeof ARRIVAL_MODES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(180)
  arrivalModeNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNumber?: string;

  @IsOptional()
  @IsISO8601()
  expectedDepartureAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(180)
  approvalContactName?: string;

  @IsOptional()
  @IsIn(['PHONE_CALL', 'EMAIL', 'OTHER'])
  approvalMedium?: 'PHONE_CALL' | 'EMAIL' | 'OTHER';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  approvalNote?: string;
}

export class CreatePreVisitDto {
  @IsOptional()
  @IsUUID()
  hostUserId?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(180)
  visitorName!: string;

  @IsEmail()
  @MaxLength(254)
  visitorEmail!: string;

  @IsISO8601()
  expectedArrivalAt!: string;
}

export class PreVisitOptionsQueryDto {
  @IsOptional()
  @IsUUID()
  hostUserId?: string;
}

export class ConfirmPreVisitDto {
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  visitorPhone!: string;

  @IsOptional()
  @IsIn(VISITOR_ID_TYPES)
  visitorIdType?: (typeof VISITOR_ID_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(20)
  visitorIdNumber?: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  purpose!: string;
}

export class UpdateVisitDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(180)
  visitorName?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  visitorEmail?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  visitorPhone?: string;

  @IsOptional()
  @IsIn(VISITOR_ID_TYPES)
  visitorIdType?: (typeof VISITOR_ID_TYPES)[number] | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  visitorIdNumber?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  purpose?: string;

  @IsOptional()
  @IsISO8601()
  expectedDepartureAt?: string;

  @IsOptional()
  @IsIn(ARRIVAL_MODES)
  arrivalMode?: (typeof ARRIVAL_MODES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(180)
  arrivalModeNote?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNumber?: string | null;
}

export class RejectVisitDto {
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export class ScanPassDto {
  @IsString()
  @MinLength(20)
  @MaxLength(120)
  token!: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class DepartmentEntryDto {
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsISO8601()
  expectedDepartureAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DepartmentExitDto {
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsOptional()
  @IsBoolean()
  allowReentry?: boolean;

  @IsOptional()
  @IsBoolean()
  hostMet?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class StartMeetingDto {
  @IsUUID()
  departmentAccessId!: string;
}

export class ExtensionRequestDto {
  @IsUUID()
  departmentAccessId!: string;

  @IsISO8601()
  requestedDepartureAt!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export class ExtensionDecisionDto {
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ExtensionGuardDecisionDto {
  @IsIn(['DONE', 'ESCALATE', 'REJECT', 'MANUAL_APPROVE'])
  decision!: 'DONE' | 'ESCALATE' | 'REJECT' | 'MANUAL_APPROVE';

  @ValidateIf((dto: ExtensionGuardDecisionDto) =>
    dto.decision === 'MANUAL_APPROVE',
  )
  @IsIn(['CALL', 'MESSAGE', 'EMAIL', 'OTHER'])
  approvalMethod?: 'CALL' | 'MESSAGE' | 'EMAIL' | 'OTHER';

  @ValidateIf(
    (dto: ExtensionGuardDecisionDto) =>
      dto.decision === 'MANUAL_APPROVE' && dto.approvalMethod === 'OTHER',
  )
  @IsString()
  @MinLength(2)
  @MaxLength(1000)
  approvalMethodOther?: string;
}

export class ExtensionHostDecisionDto {
  @IsIn(['CONFIRM', 'REJECT'])
  decision!: 'CONFIRM' | 'REJECT';
}

export class DepartmentAccessGrantDto {
  @IsUUID()
  departmentId!: string;

  @IsUUID()
  locationId!: string;

  @IsOptional()
  @IsUUID()
  hostUserId?: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  purpose!: string;

  @IsISO8601()
  expectedDepartureAt!: string;

  @IsOptional()
  @IsUUID()
  approvalContactUserId?: string;

  @IsOptional()
  @IsIn(['PHONE_CALL', 'EMAIL', 'OTHER'])
  approvalMedium?: 'PHONE_CALL' | 'EMAIL' | 'OTHER';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  approvalNote?: string;
}

export class ExtensionReasonDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class DepartmentAccessDecisionDto {
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';

  @IsOptional()
  @IsString()
  @MaxLength(180)
  approvalContactName?: string;

  @IsOptional()
  @IsIn(['PHONE_CALL', 'EMAIL', 'OTHER'])
  approvalMedium?: 'PHONE_CALL' | 'EMAIL' | 'OTHER';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  approvalNote?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  /** Marks this as a main-gate decision rather than a host/HOD decision. */
  @IsOptional()
  @IsBoolean()
  mainGateApproval?: boolean;
}

export class CheckoutDto {
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  overrideReason?: string;
}

export class HostSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search = '';

  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 15;
}

export class VisitOptionsQueryDto {
  @IsOptional()
  @IsUUID()
  departmentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search = '';

  @IsOptional()
  @IsIn(['MAIN_GATE', 'DEPARTMENT_GATE'])
  kind?: 'MAIN_GATE' | 'DEPARTMENT_GATE';

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  stayOnly = false;
}

export class PublicVisitAccessDto {
  @IsUUID()
  departmentId!: string;

  @IsUUID()
  locationId!: string;

  @IsOptional()
  @IsUUID()
  hostUserId?: string;

  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  purpose!: string;

  @IsISO8601()
  expectedDepartureAt!: string;

  @IsOptional()
  @IsISO8601()
  expectedMainGateExitAt?: string;

  @IsOptional()
  @IsBoolean()
  returnToOriginal?: boolean;
}
