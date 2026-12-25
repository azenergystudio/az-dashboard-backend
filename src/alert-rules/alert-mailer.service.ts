import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/*
 * Alert emails through the client's own mail system (Microsoft 365, Google
 * Workspace or a company SMTP server). Uses the free "nodemailer" package.
 *
 *   SMTP_HOST      e.g. smtp.office365.com / smtp.gmail.com / mail.client.com
 *   SMTP_PORT      587 (STARTTLS, default) or 465 (SSL)
 *   SMTP_USER      mailbox user, e.g. alerts@client.com
 *   SMTP_PASS      its password or app password
 *   SMTP_FROM      optional "Energy Dashboard <alerts@client.com>" (default SMTP_USER)
 *   APP_URL        optional dashboard address for the link in emails
 *
 * Without SMTP_HOST, emails are skipped and alerts stay on the dashboard.
 */
@Injectable()
export class AlertMailerService {
  private readonly logger = new Logger(AlertMailerService.name);
  private transport: any = null;
  private warned = false;

  constructor(private readonly config: ConfigService) {}

  get configured() {
    return Boolean(this.config.get<string>('SMTP_HOST'));
  }

  private async transporter() {
    if (this.transport) return this.transport;
    if (!this.configured) return null;
    let nodemailer: any;
    try {
      // Loaded only when email is configured, so the app runs without the package.
      nodemailer = await import('nodemailer' as string);
    } catch {
      if (!this.warned) this.logger.warn('SMTP is set but the "nodemailer" package is not installed: run npm install in the backend.');
      this.warned = true;
      return null;
    }
    const port = Number(this.config.get<string>('SMTP_PORT') ?? 587);
    this.transport = (nodemailer.default ?? nodemailer).createTransport({
      host: this.config.get<string>('SMTP_HOST'),
      port,
      secure: port === 465,
      auth: this.config.get<string>('SMTP_USER') ? { user: this.config.get<string>('SMTP_USER'), pass: this.config.get<string>('SMTP_PASS') } : undefined,
    });
    return this.transport;
  }

  /** Sends one email; returns false (and logs) when it could not be sent. */
  async send(to: string[], subject: string, text: string, html: string) {
    const recipients = [...new Set(to.map((t) => t.trim().toLowerCase()).filter((t) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)))];
    if (!recipients.length) return false;
    const transport = await this.transporter();
    if (!transport) return false;
    try {
      await transport.sendMail({
        from: this.config.get<string>('SMTP_FROM') || this.config.get<string>('SMTP_USER'),
        to: recipients.join(', '),
        subject,
        text,
        html,
      });
      return true;
    } catch (error) {
      this.logger.warn(`Alert email failed: ${(error as Error).message}`);
      return false;
    }
  }

  get appUrl() {
    return (this.config.get<string>('APP_URL') ?? '').replace(/\/$/, '');
  }
}
