import nodemailer from 'nodemailer'
import { logEvent } from '../utils/logger.js'

export function createEmailService(config) {
  const sentEmails = []
  const hasSmtp = Boolean(config.smtp?.host)

  const transporter = hasSmtp
    ? nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.port === 465,
        auth: config.smtp.user
          ? { user: config.smtp.user, pass: config.smtp.pass }
          : undefined,
      })
    : nodemailer.createTransport({ jsonTransport: true })

  async function sendPasswordResetEmail({ to, name, resetToken }) {
    const subject = 'DocuFlow Password Reset Request'
    const text = [
      `Hello ${name || 'there'},`,
      '',
      'We received a request to reset your DocuFlow password.',
      `Use this reset token to complete your password reset: ${resetToken}`,
      '',
      'This token expires in 1 hour. If you did not request this, you can safely ignore this email.',
    ].join('\n')

    const info = await transporter.sendMail({
      from: config.smtp?.from || 'no-reply@docuflow.local',
      to,
      subject,
      text,
    })

    if (!hasSmtp) {
      sentEmails.push({
        to,
        subject,
        text,
        resetToken,
        sentAt: Date.now(),
      })
      logEvent('info', 'email_queued_json_transport', { to, subject })
    }

    return info
  }

  return {
    sendPasswordResetEmail,
    sentEmails,
  }
}
