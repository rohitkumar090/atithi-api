import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';

interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

@Injectable()
export class EmailService {
  constructor(private readonly config: ConfigService) {}

  assertConfigured(): void {
    const required = [
      'MAIL_HOST',
      'MAIL_USERNAME',
      'MAIL_PASSWORD',
      'MAIL_FROM_ADDRESS',
      'FRONTEND_URL',
    ];
    if (required.some((key) => !this.config.get<string>(key))) {
      throw new InternalServerErrorException(
        'Email delivery is not configured',
      );
    }
    const port = Number(this.config.get<string>('MAIL_PORT') ?? '587');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new InternalServerErrorException(
        'Email delivery has an invalid SMTP port',
      );
    }
  }

  async sendPasswordLink(
    to: string,
    fullName: string,
    token: string,
    subject: string,
  ): Promise<void> {
    this.assertConfigured();
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    if (!frontendUrl) {
      throw new InternalServerErrorException('Email delivery is not configured');
    }
    const linkPath =
      subject === 'Activate your Atithi account'
        ? 'set-password'
        : 'reset-password';
    const link = new URL(`/${linkPath}`, frontendUrl);
    link.searchParams.set('token', token);

    await this.sendMail({
      to,
      subject,
      text: `Hello ${fullName},\n\nUse this secure, one-time link to continue: ${link.toString()}\n\nIf you did not request this, you can ignore this email.`,
      html: `<p>Hello ${escapeHtml(fullName)},</p><p>Use this secure, one-time link to continue:</p><p><a href="${escapeHtml(link.toString())}">Continue to Atithi</a></p><p>If you did not request this, you can ignore this email.</p>`,
    });
  }

  async sendAccountCreated(
    to: string,
    fullName: string,
    temporaryPassword: string,
  ): Promise<void> {
    this.assertConfigured();
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    if (!frontendUrl) {
      throw new InternalServerErrorException('Email delivery is not configured');
    }
    const loginUrl = new URL(
      '/login',
      frontendUrl,
    ).toString();
    const safeName = escapeHtml(fullName);
    const safeEmail = escapeHtml(to);
    const safePassword = escapeHtml(temporaryPassword);
    const safeLoginUrl = escapeHtml(loginUrl);

    await this.sendMail({
      to,
      subject: 'Your Atithi account has been created',
      text: `Hello ${fullName},\n\nYour account has been created and is ready to use.\n\nEmail: ${to}\nTemporary password: ${temporaryPassword}\n\nSign in: ${loginUrl}\n\nFor your security, change your temporary password after your first sign-in.`,
      html: `<div style="max-width:560px;margin:24px auto;border:1px solid #dce3e8;border-radius:8px;overflow:hidden;font-family:Arial,sans-serif;color:#333"><div style="background:#006b68;color:#fff;padding:18px;text-align:center;font-size:18px;font-weight:bold">Welcome to Atithi</div><div style="padding:20px 16px"><p>Hello ${safeName},</p><p>Your account has been successfully created and is ready to use. Below are your login credentials.</p><div style="background:#f5f7f9;border-radius:8px;padding:14px"><p><strong>Email:</strong> <a href="mailto:${safeEmail}">${safeEmail}</a></p><p><strong>Password:</strong> ${safePassword}</p></div><p style="color:#d93025;font-style:italic">For your security, change your temporary password immediately after your first sign-in.</p><p style="margin-top:24px"><a href="${safeLoginUrl}" style="display:inline-block;background:#006b68;color:#fff;text-decoration:none;padding:12px 18px;border-radius:5px;font-weight:bold">Login Now</a></p></div></div>`,
    });
  }

  /** Plain notification email used by the visit workflow. */
  async sendNotification(
    to: string,
    subject: string,
    text: string,
  ): Promise<void> {
    this.assertConfigured();
    await this.sendMail({
      to,
      subject,
      text,
      html: `<div style="max-width:560px;margin:24px auto;font-family:Arial,sans-serif;color:#333"><p>${escapeHtml(text).replace(/\n/g, '<br />')}</p><p style="color:#6b7280;font-size:12px">This message was sent by Atithi visitor management.</p></div>`,
    });
  }

  isConfigured(): boolean {
    return [
      'MAIL_HOST',
      'MAIL_USERNAME',
      'MAIL_PASSWORD',
      'MAIL_FROM_ADDRESS',
    ].every((key) => Boolean(this.config.get<string>(key)));
  }

  private async sendMail(message: OutgoingEmail): Promise<void> {
    this.assertConfigured();
    const port = Number(this.config.get<string>('MAIL_PORT') ?? '587');
    const transporter = nodemailer.createTransport({
      host: this.config.get<string>('MAIL_HOST'),
      port,
      secure: port === 465,
      auth: {
        user: this.config.get<string>('MAIL_USERNAME'),
        pass: this.config.get<string>('MAIL_PASSWORD'),
      },
    });
    const fromName = this.config.get<string>('MAIL_FROM_NAME') ?? 'Atithi';
    const fromAddress = this.config.get<string>('MAIL_FROM_ADDRESS');

    try {
      await transporter.sendMail({
        ...message,
        from: `"${fromName}" <${fromAddress}>`,
      });
    } catch (error) {
      throw new InternalServerErrorException(
        `Could not send email: ${error instanceof Error ? error.message : 'SMTP error'}`,
      );
    }
  }
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character] ?? character;
  });
}
