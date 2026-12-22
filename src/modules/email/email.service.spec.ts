import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const smtp = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: { createTransport: smtp.createTransport },
}));

import { EmailService, escapeHtml } from './email.service.js';

describe('email html escaping', () => {
  it('escapes user-controlled markup', () => {
    expect(escapeHtml(`<admin "x">`)).toBe('&lt;admin &quot;x&quot;&gt;');
  });
});

describe('account-created email', () => {
  beforeEach(() => {
    smtp.sendMail.mockClear();
    smtp.createTransport.mockReturnValue({ sendMail: smtp.sendMail });
    smtp.sendMail.mockResolvedValue({});
  });

  it('sends temporary credentials and a login link to the new user', async () => {
    const config = new ConfigService({
      MAIL_HOST: 'smtp.example.test',
      MAIL_PORT: '587',
      MAIL_USERNAME: 'mailer@example.test',
      MAIL_PASSWORD: 'test-secret',
      MAIL_FROM_ADDRESS: 'mailer@example.test',
      MAIL_FROM_NAME: 'Atithi',
      FRONTEND_URL: 'http://localhost:5173',
    });

    await new EmailService(config).sendAccountCreated(
      'new.user@example.test',
      'New User',
      'temporary-test-password',
    );

    expect(smtp.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'new.user@example.test',
        subject: 'Your Atithi account has been created',
        text: expect.stringContaining('temporary-test-password'),
        html: expect.stringContaining('Login Now'),
      }),
    );
    expect(smtp.sendMail.mock.calls[0]?.[0].html).toContain(
      'http://localhost:5173/login',
    );
  });
});
