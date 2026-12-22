import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import QRCode from 'qrcode';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  DEPARTMENT_GATE,
  GATE_CATEGORIES,
  LOCATION_QR_PREFIX,
  MAIN_GATE,
} from './guard-duty.constants.js';

const LOCATION_SELECT = {
  id: true,
  name: true,
  code: true,
  isActive: true,
  organizationId: true,
  departmentId: true,
  department: { select: { id: true, name: true } },
  locationType: { select: { id: true, code: true, name: true } },
} satisfies Prisma.LocationSelect;

/** Gate QR codes. The QR payload holds an opaque random credential only. */
@Injectable()
export class LocationQrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private key(): Buffer {
    const secret =
      this.config.get<string>('QR_CREDENTIAL_SECRET') ??
      process.env.QR_CREDENTIAL_SECRET ??
      process.env.COOKIE_SECRET ??
      'atithi-local-gate-qr-credential-secret';
    return createHash('sha256').update(secret).digest();
  }

  private encrypt(payload: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const encrypted = Buffer.concat([
      cipher.update(payload, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
  }

  private decrypt(value: string): string {
    const [ivPart, tagPart, dataPart] = value.split('.');
    if (!ivPart || !tagPart || !dataPart) {
      throw new ConflictException('The stored gate QR credential is unreadable');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key(),
      Buffer.from(ivPart, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  private hash(payload: string): string {
    return createHash('sha256').update(payload).digest('hex');
  }

  private newPayload(tokenVersion: number): string {
    // The version prefix only helps support; the secret is the random part.
    return `${LOCATION_QR_PREFIX}v${tokenVersion}:${randomBytes(32).toString('base64url')}`;
  }

  private reference(): string {
    return `GATE-${randomBytes(5).toString('hex').toUpperCase()}`;
  }

  async eligibleGateLocation(locationId: string) {
    const location = await this.prisma.location.findFirst({
      where: { id: locationId, deletedAt: null },
      select: LOCATION_SELECT,
    });
    if (!location) throw new NotFoundException('Location not found');
    const typeCode = location.locationType?.code;
    if (!typeCode || !GATE_CATEGORIES.includes(typeCode as never)) {
      throw new BadRequestException(
        'Gate QR codes can only be generated for main gate and department gate locations',
      );
    }
    if (typeCode === DEPARTMENT_GATE && !location.departmentId) {
      throw new BadRequestException(
        'Link this department gate to a department before generating its QR code',
      );
    }
    if (!location.isActive) {
      throw new BadRequestException(
        'This location is inactive. Activate it before generating a gate QR code',
      );
    }
    return location;
  }

  private async activeCredential(locationId: string) {
    return this.prisma.locationQrCredential.findFirst({
      where: { locationId, isActive: true },
      orderBy: { generatedAt: 'desc' },
    });
  }

  private async latestCredential(locationId: string) {
    return this.prisma.locationQrCredential.findFirst({
      where: { locationId },
      orderBy: { tokenVersion: 'desc' },
    });
  }

  private async buildDetails(
    location: NonNullable<
      Awaited<ReturnType<LocationQrService['eligibleGateLocation']>>
    >,
    credential: Prisma.LocationQrCredentialGetPayload<object> | null,
  ) {
    let payload: string | null = null;
    if (credential?.isActive) {
      try {
        payload = this.decrypt(credential.encryptedCredential);
      } catch {
        payload = null;
      }
    }
    const qrSvg =
      payload === null
        ? null
        : await QRCode.toString(payload, {
            type: 'svg',
            margin: 1,
            width: 260,
            errorCorrectionLevel: 'M',
          });
    return {
      location: {
        id: location.id,
        name: location.name,
        code: location.code,
        isActive: location.isActive,
        locationType: location.locationType,
        department: location.department,
      },
      credential: credential
        ? {
            id: credential.id,
            reference: credential.credentialReference,
            isActive: credential.isActive,
            tokenVersion: credential.tokenVersion,
            generatedAt: credential.generatedAt,
            revokedAt: credential.revokedAt,
          }
        : null,
      qrSvg,
    };
  }

  async details(locationId: string) {
    const location = await this.eligibleGateLocation(locationId);
    const credential =
      (await this.activeCredential(locationId)) ??
      (await this.latestCredential(locationId));
    return this.buildDetails(location, credential);
  }

  /**
   * Creates the credential once. A gate location keeps one fixed QR code:
   * calling it again returns the active one and never creates a new one.
   */
  async generate(locationId: string, actorId: string | null) {
    const location = await this.eligibleGateLocation(locationId);
    const existing = await this.latestCredential(locationId);
    if (existing) {
      if (existing.isActive) return this.buildDetails(location, existing);
      throw new ConflictException(
        'This gate QR code was already generated and cannot be changed',
      );
    }
    const credential = await this.createCredential(locationId, 1, actorId);
    await this.audit(actorId, 'location_qr.generated', locationId, {
      reference: credential.credentialReference,
      tokenVersion: credential.tokenVersion,
    });
    return this.buildDetails(location, credential);
  }

  /** Gate QR codes are generated once and never change. */
  async regenerate(locationId: string, actorId: string | null) {
    await this.eligibleGateLocation(locationId);
    await this.audit(actorId, 'location_qr.regenerate_refused', locationId, {});
    throw new ConflictException(
      'Gate location QR codes are generated only once and cannot be regenerated',
    );
  }

  async revoke(locationId: string, actorId: string) {
    const location = await this.eligibleGateLocation(locationId);
    const active = await this.activeCredential(locationId);
    if (active) {
      await this.prisma.locationQrCredential.update({
        where: { id: active.id },
        data: { isActive: false, revokedAt: new Date(), revokedBy: actorId },
      });
      await this.audit(actorId, 'location_qr.revoked', locationId, {
        reference: active.credentialReference,
      });
    }
    return this.buildDetails(location, null);
  }

  /** Generates a QR when a gate location is created, if none exists yet. */
  async ensureForLocation(locationId: string, actorId: string | null) {
    const existing = await this.latestCredential(locationId);
    if (existing) return;
    try {
      await this.generate(locationId, actorId);
    } catch {
      // The location may not be a gate; masters keep working without a QR.
    }
  }

  async downloadPng(locationId: string): Promise<Buffer> {
    const location = await this.eligibleGateLocation(locationId);
    const credential = await this.activeCredential(locationId);
    if (!credential || !credential.isActive) {
      throw new NotFoundException('Generate the gate QR code first');
    }
    const payload = this.decrypt(credential.encryptedCredential);
    return QRCode.toBuffer(payload, {
      type: 'png',
      width: 1024,
      margin: 2,
      errorCorrectionLevel: 'M',
    });
  }

  /**
   * Resolves a scanned gate payload to its active gate location.
   * Visitor pass tokens never carry this prefix, so the two QR workflows
   * cannot be used for each other.
   */
  async resolvePayload(payload: string): Promise<{
    location: NonNullable<Awaited<ReturnType<LocationQrService['eligibleGateLocation']>>>;
    credentialId: string;
    locationType: 'MAIN_GATE' | 'DEPARTMENT_GATE';
  }> {
    const value = payload.trim();
    if (!value.startsWith(LOCATION_QR_PREFIX)) {
      throw new BadRequestException('This is not a gate location QR code');
    }
    const credential = await this.prisma.locationQrCredential.findUnique({
      where: { credentialHash: this.hash(value) },
    });
    if (!credential) {
      throw new NotFoundException('This gate QR code is not recognised');
    }
    if (!credential.isActive || credential.revokedAt) {
      throw new ConflictException(
        'This gate QR code was revoked. Ask the administrator for the current QR code',
      );
    }
    const location = await this.prisma.location.findFirst({
      where: { id: credential.locationId, deletedAt: null },
      select: LOCATION_SELECT,
    });
    if (!location) {
      throw new NotFoundException('The gate for this QR code no longer exists');
    }
    if (!location.isActive) {
      throw new ConflictException(
        'The gate for this QR code is inactive. Duty cannot be started here',
      );
    }
    const typeCode = location.locationType?.code;
    if (typeCode !== MAIN_GATE && typeCode !== DEPARTMENT_GATE) {
      throw new ConflictException('This location is not a gate');
    }
    if (typeCode === DEPARTMENT_GATE && !location.departmentId) {
      throw new ConflictException(
        'This department gate is not linked to a department',
      );
    }
    return {
      location,
      credentialId: credential.id,
      locationType: typeCode,
    };
  }

  private createCredential(
    locationId: string,
    tokenVersion: number,
    actorId: string | null,
  ) {
    const payload = this.newPayload(tokenVersion);
    return this.prisma.locationQrCredential.create({
      data: {
        locationId,
        credentialReference: this.reference(),
        credentialHash: this.hash(payload),
        encryptedCredential: this.encrypt(payload),
        isActive: true,
        tokenVersion,
        generatedBy: actorId,
      },
    });
  }

  private async audit(
    actorId: string | null,
    action: string,
    locationId: string,
    summary: object,
  ) {
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        entityType: 'Location',
        entityId: locationId,
        summary,
        ...auditRequestMetadata(),
      },
    });
  }
}
