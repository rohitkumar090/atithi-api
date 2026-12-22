import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Visitor passes. The QR payload is a 256-bit random token: it carries no
 * visitor data, cannot be guessed, and is revoked by clearing/reissuing it.
 */
@Injectable()
export class VisitPassService {
  constructor(private readonly prisma: PrismaService) {}

  private newToken(): string {
    return randomBytes(32).toString('base64url');
  }

  async issue(visitId: string, issuedByUserId: string | null) {
    const existing = await this.prisma.visitPass.findUnique({
      where: { visitId },
    });
    if (existing) {
      if (existing.revokedAt) {
        return this.prisma.visitPass.update({
          where: { id: existing.id },
          data: { revokedAt: null },
        });
      }
      return existing;
    }
    return this.prisma.visitPass.create({
      data: { visitId, token: this.newToken(), issuedByUserId },
    });
  }

  issueInTransaction(
    transaction: Prisma.TransactionClient,
    visitId: string,
    issuedByUserId: string | null,
  ) {
    return transaction.visitPass.create({
      data: { visitId, token: this.newToken(), issuedByUserId },
    });
  }

  async revoke(visitId: string): Promise<void> {
    await this.prisma.visitPass.updateMany({
      where: { visitId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async findActiveByToken(token: string) {
    return this.prisma.visitPass.findFirst({
      where: { token, revokedAt: null },
      include: {
        visit: {
          include: {
            host: { select: { id: true, fullName: true, email: true, phone: true } },
            department: { select: { id: true, name: true } },
            destinationLocation: { select: { id: true, name: true } },
            mainGateLocation: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async findByTokenIncludingRevoked(token: string) {
    return this.prisma.visitPass.findUnique({
      where: { token },
      include: {
        visit: {
          include: {
            host: { select: { id: true, fullName: true, email: true, phone: true } },
            department: { select: { id: true, name: true } },
            destinationLocation: { select: { id: true, name: true } },
            mainGateLocation: { select: { id: true, name: true } },
          },
        },
      },
    });
  }

  async qrSvg(visitId: string): Promise<{ qrSvg: string; visitNumber: string }> {
    const pass = await this.prisma.visitPass.findFirst({
      where: { visitId, revokedAt: null },
      include: { visit: { select: { visitNumber: true } } },
    });
    if (!pass) throw new NotFoundException('This visit has no active pass');
    const qrSvg = await QRCode.toString(pass.token, {
      type: 'svg',
      margin: 1,
      width: 240,
      errorCorrectionLevel: 'M',
    });
    return { qrSvg, visitNumber: pass.visit.visitNumber };
  }
}
