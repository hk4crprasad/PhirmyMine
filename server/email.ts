import nodemailer from 'nodemailer';
export type EmailKind =
  'invitation' | 'welcome' | 'server-ready' | 'session-ending' | 'maintenance' | 'backup-failed';
export type EmailData = {
  name?: string;
  world?: string;
  url?: string;
  email?: string;
  detail?: string;
};
export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const copy: Record<
  EmailKind,
  { subject: string; kicker: string; title: string; body: string; button: string }
> = {
  invitation: {
    subject: 'Your invitation to Phirmy Mine',
    kicker: 'A LITTLE SPACE, JUST FOR YOU',
    title: 'Your next world starts here.',
    body: 'You’ve been invited to the Phirmy Mine beta. A place for shared adventures, ambitious builds, and your favourite people. Sign in with the Google account this invitation was sent to.',
    button: 'Accept your invitation',
  },
  welcome: {
    subject: 'Make yourself at home · Phirmy Mine',
    kicker: 'WELCOME TO YOUR LITTLE CORNER',
    title: 'The first block is yours.',
    body: 'Your invitation is redeemed. You can now create a Minecraft world for Java and Bedrock players to enjoy together. We’ll take care of the hosting.',
    button: 'Create your world',
  },
  'server-ready': {
    subject: 'Your world is ready · Phirmy Mine',
    kicker: 'MEET YOU AT SPAWN',
    title: 'Let the adventure begin.',
    body: 'Your server has started and is ready for your crew. Your dashboard has the Java address and Bedrock port to share with your friends.',
    button: 'Open your world',
  },
  'session-ending': {
    subject: 'A little heads-up · Phirmy Mine',
    kicker: 'MAKING ROOM FOR EVERYONE',
    title: 'Your session ends soon.',
    body: 'Another world is waiting for its turn. Your server will save and stop shortly. Your builds are safe, and you can join the start queue again from your dashboard.',
    button: 'Visit your dashboard',
  },
  maintenance: {
    subject: 'A note about your world · Phirmy Mine',
    kicker: 'LOOKING AFTER YOUR ADVENTURES',
    title: 'A short pause. A safe world.',
    body: 'We’re carrying out scheduled maintenance and recovery backups. Active worlds are saved before they stop. Check your dashboard for their current status.',
    button: 'Check your world',
  },
  'backup-failed': {
    subject: 'Backup needs attention · Phirmy Mine',
    kicker: 'A NOTE FROM YOUR HOST',
    title: 'Let’s keep those memories safe.',
    body: 'A requested backup could not be completed. Your current world has not been replaced. Visit your dashboard to review the operation before retrying.',
    button: 'Review your backup',
  },
};
export function renderEmail(kind: EmailKind, data: EmailData = {}) {
  const c = copy[kind],
    url = new URL(data.url || 'https://appc.phirmy.com/');
  if (url.protocol !== 'https:' || !['appc.phirmy.com', 'mine.phirmy.com'].includes(url.hostname))
    throw new Error('Email action must use an approved Phirmy origin');
  const greeting = data.name ? 'Hi ' + data.name + ',' : 'Hello,',
    subject = c.subject;
  const detail =
    data.detail ||
    (kind === 'invitation'
      ? 'This invitation is valid for seven days and can be used once.'
      : 'Free hosting, with room for each other.');
  const text = [
    greeting,
    '',
    c.title,
    c.body,
    '',
    data.world ? 'World: ' + data.world : '',
    data.email ? 'Google account: ' + data.email : '',
    detail,
    '',
    c.button + ': ' + url.href,
    '',
    'Need a hand? support@phirmy.com',
    'Phirmy Mine · Build. Scale. Together.',
  ]
    .filter((v) => v !== '')
    .join('\n\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title><style>@media(max-width:600px){.outer{padding:20px 12px!important}.content{padding:30px 24px!important}.headline{font-size:31px!important}.button{display:block!important;text-align:center!important}}</style></head><body style="margin:0;padding:0;background:#f3f5fb;color:#12151f;font-family:Manrope,Arial,sans-serif"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(c.title + ' ' + c.body)}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f5fb"><tr><td class="outer" align="center" style="padding:48px 20px"><table role="presentation" width="560" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px"><tr><td style="padding:0 8px 24px"><img src="cid:phirmy-logo" alt="Phirmy — Build. Scale. Together." width="164" style="display:block;width:164px;max-width:100%;height:auto;border:0"><span style="display:block;margin-top:12px;color:#626d84;font-size:10px;letter-spacing:3px">MINECRAFT HOSTING</span></td></tr><tr><td style="background:#ffffff;border:1px solid #e2e5f0;border-top:4px solid #5146b5;border-radius:4px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td class="content" style="padding:40px"><p style="margin:0 0 23px;color:#5146b5;font-size:10px;font-weight:bold;letter-spacing:2px">${escapeHtml(c.kicker)}</p><p style="margin:0 0 12px;font-size:14px;color:#626d84">${escapeHtml(greeting)}</p><h1 class="headline" style="margin:0 0 22px;font-size:36px;line-height:1.18;letter-spacing:-1px;font-weight:700;color:#12151f">${escapeHtml(c.title)}</h1><p style="margin:0 0 24px;font-size:15px;line-height:1.8;color:#626d84">${escapeHtml(c.body)}</p>${data.world ? `<p style="padding:16px 18px;margin:0 0 22px;background:#f0eeff;border-left:3px solid #afa8ff;font-size:14px;color:#343354"><strong>Your world</strong><br>${escapeHtml(data.world)}</p>` : ''}${data.email ? `<p style="font-size:13px;color:#626d84">Use your Google account:<br><strong style="color:#12151f">${escapeHtml(data.email)}</strong></p>` : ''}<table role="presentation" cellspacing="0" cellpadding="0" style="margin:28px 0"><tr><td bgcolor="#5146b5" style="border-radius:4px"><a class="button" href="${escapeHtml(url.href)}" style="display:inline-block;padding:16px 24px;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;border:1px solid #5146b5;border-radius:4px">${escapeHtml(c.button)}</a></td></tr></table><p style="margin:0;font-size:12px;line-height:1.8;color:#7a849b">${escapeHtml(detail)}</p></td></tr></table></td></tr><tr><td style="padding:25px 8px;font-size:11px;line-height:1.8;color:#7a849b"><strong style="color:#343354">A little space for a world of your own.</strong><br>Need a hand? <a href="mailto:support@phirmy.com" style="color:#5146b5;text-decoration:none">support@phirmy.com</a><br><span style="color:#a5aec3">Phirmy Mine · Build. Scale. Together.</span></td></tr></table></td></tr></table></body></html>`;
  return { subject, html, text };
}
export function mailTransport() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURITY === 'ssl',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
    connectionTimeout: 10000,
    socketTimeout: 15000,
  });
}
export async function sendEmail(to: string, kind: EmailKind, data: EmailData) {
  const content = renderEmail(kind, data);
  return mailTransport().sendMail({
    from: process.env.SMTP_FROM || 'Phirmy <support@phirmy.com>',
    to,
    ...content,
    attachments: [
      {
        filename: 'phirmy.png',
        path: new URL('../public/brand/phirmy-dark.png', import.meta.url).pathname,
        cid: 'phirmy-logo',
      },
    ],
  });
}
