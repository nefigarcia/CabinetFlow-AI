// Transactional + onboarding email templates. Every template returns a
// subject, an HTML body and a plain-text body. All user-supplied values
// (names, project names) pass through `esc()` before entering HTML.
//
// Design: light, table-based layout (renders in Outlook/Gmail), the
// CabinetFlow wordmark with the product's gold accent (#E8C547), readable
// 16px body type, and exactly ONE primary call to action per message.
// No tracking pixels or redirect links are added by this module.

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

const GOLD = "#E8C547";
const INK = "#111214";
const MUTED = "#5A6070";
const BORDER = "#E6E3DC";

export function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Strip characters that could break a subject header or text layout. */
function clean(value: string, max = 100): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, max);
}

function greetingName(firstName: string | null | undefined): string {
  const n = clean(firstName ?? "", 60);
  return n.length > 0 ? n : "there";
}

interface LayoutInput {
  preheader: string;
  /** Pre-escaped HTML paragraphs / blocks. */
  bodyHtml: string;
  cta?: { label: string; url: string };
  /** Pre-escaped HTML shown after the CTA (sign-off, help text). */
  afterHtml?: string;
  footerHtml: string;
}

function paragraph(html: string): string {
  return `<p style="margin:0 0 16px 0;font-size:16px;line-height:1.6;color:${INK};">${html}</p>`;
}

function layout(input: LayoutInput): string {
  const cta = input.cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;">
        <tr><td style="border-radius:8px;background:${GOLD};">
          <a href="${esc(input.cta.url)}" target="_blank" rel="noopener"
             style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:${INK};text-decoration:none;border-radius:8px;">
            ${esc(input.cta.label)}
          </a>
        </td></tr>
      </table>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>CabinetFlow</title>
</head>
<body style="margin:0;padding:0;background:#F6F5F2;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(input.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F6F5F2;">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
           style="max-width:560px;background:#FFFFFF;border:1px solid ${BORDER};border-radius:12px;">
      <tr><td style="padding:24px 32px 0 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
          <td style="width:10px;height:10px;border-radius:5px;background:${GOLD};"></td>
          <td style="padding-left:10px;font-family:Menlo,Consolas,monospace;font-size:14px;font-weight:700;letter-spacing:1px;color:${INK};">CabinetFlow AI</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:24px 32px 8px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
        ${input.bodyHtml}
        ${cta}
        ${input.afterHtml ?? ""}
      </td></tr>
      <tr><td style="padding:16px 32px 24px 32px;border-top:1px solid ${BORDER};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:${MUTED};">
        ${input.footerHtml}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

const SECURITY_FOOTER_HTML =
  "You received this security email because of activity on your CabinetFlow account. It is sent regardless of email preferences.";
const SECURITY_FOOTER_TEXT =
  "You received this security email because of activity on your CabinetFlow account.";

function onboardingFooter(unsubscribeUrl: string, postalAddress?: string): { html: string; text: string } {
  const addr = postalAddress ? clean(postalAddress, 200) : "";
  return {
    html:
      `You're receiving this because you recently created a CabinetFlow account. ` +
      `<a href="${esc(unsubscribeUrl)}" style="color:${MUTED};text-decoration:underline;">Unsubscribe from onboarding emails</a>.` +
      (addr ? `<br>${esc(addr)}` : ""),
    text:
      `You're receiving this because you recently created a CabinetFlow account.\n` +
      `Unsubscribe from onboarding emails: ${unsubscribeUrl}` +
      (addr ? `\n${addr}` : ""),
  };
}

const FOUNDER_SIGNOFF_HTML = paragraph("Nefi<br>Founder, CabinetFlow");
const FOUNDER_SIGNOFF_TEXT = "Nefi\nFounder, CabinetFlow";

// ─── Security emails ────────────────────────────────────────────────────

export function verificationCodeEmail(input: {
  firstName?: string | null;
  code: string;
  expiresInMinutes: number;
}): RenderedEmail {
  const name = greetingName(input.firstName);
  const spaced = `${input.code.slice(0, 3)} ${input.code.slice(3)}`;
  const subject = "Your CabinetFlow verification code";
  const html = layout({
    preheader: `Your code expires in ${input.expiresInMinutes} minutes.`,
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph("Enter this code to verify your email address:") +
      `<p style="margin:0 0 20px 0;font-family:Menlo,Consolas,monospace;font-size:32px;font-weight:700;letter-spacing:6px;color:${INK};">${esc(spaced)}</p>` +
      paragraph(
        `The code expires in ${input.expiresInMinutes} minutes and can be used once. ` +
          "If you didn't request it, you can ignore this email — no account is created without the code.",
      ),
    footerHtml: SECURITY_FOOTER_HTML,
  });
  const text =
    `Hi ${name},\n\nEnter this code to verify your email address:\n\n    ${spaced}\n\n` +
    `The code expires in ${input.expiresInMinutes} minutes and can be used once. ` +
    `If you didn't request it, you can ignore this email — no account is created without the code.\n\n` +
    `— CabinetFlow\n\n${SECURITY_FOOTER_TEXT}`;
  return { subject, html, text };
}

export function accountExistsEmail(input: {
  firstName?: string | null;
  loginUrl: string;
  forgotPasswordUrl: string;
}): RenderedEmail {
  const name = greetingName(input.firstName);
  const subject = "You already have a CabinetFlow account";
  const html = layout({
    preheader: "Someone tried to create a new account with this email.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph(
        "Someone (hopefully you) just tried to create a new CabinetFlow account with this email address. " +
          "You already have an account, so no new account was created.",
      ),
    cta: { label: "Sign in to CabinetFlow", url: input.loginUrl },
    afterHtml: paragraph(
      `Forgot your password? <a href="${esc(input.forgotPasswordUrl)}" style="color:${INK};">Reset it here</a>. ` +
        "If this wasn't you, no action is needed.",
    ),
    footerHtml: SECURITY_FOOTER_HTML,
  });
  const text =
    `Hi ${name},\n\nSomeone (hopefully you) just tried to create a new CabinetFlow account with this email address. ` +
    `You already have an account, so no new account was created.\n\nSign in: ${input.loginUrl}\n` +
    `Forgot your password? ${input.forgotPasswordUrl}\n\nIf this wasn't you, no action is needed.\n\n${SECURITY_FOOTER_TEXT}`;
  return { subject, html, text };
}

export function passwordResetEmail(input: {
  firstName?: string | null;
  resetUrl: string;
  expiresInMinutes: number;
}): RenderedEmail {
  const name = greetingName(input.firstName);
  const subject = "Reset your CabinetFlow password";
  const html = layout({
    preheader: `This link expires in ${input.expiresInMinutes} minutes.`,
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph("We received a request to reset the password for your CabinetFlow account."),
    cta: { label: "Choose a new password", url: input.resetUrl },
    afterHtml: paragraph(
      `This link expires in ${input.expiresInMinutes} minutes and works once. ` +
        "If you didn't ask to reset your password, you can ignore this email — your password won't change.",
    ),
    footerHtml: SECURITY_FOOTER_HTML,
  });
  const text =
    `Hi ${name},\n\nWe received a request to reset the password for your CabinetFlow account.\n\n` +
    `Choose a new password: ${input.resetUrl}\n\nThis link expires in ${input.expiresInMinutes} minutes and works once. ` +
    `If you didn't ask to reset your password, you can ignore this email — your password won't change.\n\n${SECURITY_FOOTER_TEXT}`;
  return { subject, html, text };
}

export function googleAccountPasswordHelpEmail(input: {
  firstName?: string | null;
  loginUrl: string;
  setPasswordUrl: string;
  expiresInMinutes: number;
}): RenderedEmail {
  const name = greetingName(input.firstName);
  const subject = "How to sign in to CabinetFlow";
  const html = layout({
    preheader: "Your account signs in with Google.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph(
        "We received a password reset request, but your CabinetFlow account signs in with Google and doesn't have a password. " +
          "Use <strong>Continue with Google</strong> on the sign-in page.",
      ),
    cta: { label: "Sign in with Google", url: input.loginUrl },
    afterHtml: paragraph(
      `Prefer to also sign in with a password? <a href="${esc(input.setPasswordUrl)}" style="color:${INK};">Set a password</a> ` +
        `(link expires in ${input.expiresInMinutes} minutes). If you didn't make this request, you can ignore this email.`,
    ),
    footerHtml: SECURITY_FOOTER_HTML,
  });
  const text =
    `Hi ${name},\n\nWe received a password reset request, but your CabinetFlow account signs in with Google and doesn't have a password. ` +
    `Use "Continue with Google" on the sign-in page: ${input.loginUrl}\n\n` +
    `Prefer to also sign in with a password? Set one here (expires in ${input.expiresInMinutes} minutes): ${input.setPasswordUrl}\n\n` +
    `If you didn't make this request, you can ignore this email.\n\n${SECURITY_FOOTER_TEXT}`;
  return { subject, html, text };
}

export function passwordChangedEmail(input: {
  firstName?: string | null;
  changedAt: Date;
  forgotPasswordUrl: string;
}): RenderedEmail {
  const name = greetingName(input.firstName);
  const when = input.changedAt.toUTCString();
  const subject = "Your CabinetFlow password was changed";
  const html = layout({
    preheader: "If this was you, no action is needed.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph(`The password for your CabinetFlow account was changed on ${esc(when)}. All other sessions were signed out.`) +
      paragraph("If this was you, no action is needed."),
    cta: { label: "I didn't change it — secure my account", url: input.forgotPasswordUrl },
    afterHtml: paragraph("If you didn't change your password, reset it immediately and reply to this email so we can help."),
    footerHtml: SECURITY_FOOTER_HTML,
  });
  const text =
    `Hi ${name},\n\nThe password for your CabinetFlow account was changed on ${when}. All other sessions were signed out.\n\n` +
    `If this was you, no action is needed.\n\nIf you didn't change your password, reset it immediately: ${input.forgotPasswordUrl}\n` +
    `and reply to this email so we can help.\n\n${SECURITY_FOOTER_TEXT}`;
  return { subject, html, text };
}

// ─── Onboarding emails (nonessential — unsubscribe honoured) ────────────

export interface OnboardingFooterInput {
  unsubscribeUrl: string;
  postalAddress?: string;
}

export function welcomeEmail(input: {
  firstName?: string | null;
  ctaUrl: string;
} & OnboardingFooterInput): RenderedEmail {
  const name = greetingName(input.firstName);
  const footer = onboardingFooter(input.unsubscribeUrl, input.postalAddress);
  const subject = "Your CabinetFlow workspace is ready";
  const html = layout({
    preheader: "Start with your first cabinet.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph("Welcome to CabinetFlow! I'm Nefi, the founder.") +
      paragraph("I built CabinetFlow to help cabinetmakers spend less time planning and more time building.") +
      paragraph("Start with your first cabinet and explore how you can turn your ideas into a working design."),
    cta: { label: "Design my first cabinet", url: input.ctaUrl },
    afterHtml:
      paragraph(
        "If you have any questions or something doesn't work as expected, reply directly to this email. I'd love to hear from you.",
      ) + FOUNDER_SIGNOFF_HTML,
    footerHtml: footer.html,
  });
  const text =
    `Hi ${name},\n\nWelcome to CabinetFlow! I'm Nefi, the founder.\n\n` +
    `I built CabinetFlow to help cabinetmakers spend less time planning and more time building.\n\n` +
    `Start with your first cabinet and explore how you can turn your ideas into a working design.\n\n` +
    `Design my first cabinet: ${input.ctaUrl}\n\n` +
    `If you have any questions or something doesn't work as expected, reply directly to this email. I'd love to hear from you.\n\n` +
    `${FOUNDER_SIGNOFF_TEXT}\n\n${footer.text}`;
  return { subject, html, text };
}

export function reminderNoProjectEmail(input: {
  firstName?: string | null;
  ctaUrl: string;
} & OnboardingFooterInput): RenderedEmail {
  const name = greetingName(input.firstName);
  const footer = onboardingFooter(input.unsubscribeUrl, input.postalAddress);
  const subject = "Ready to design your first cabinet?";
  const html = layout({
    preheader: "Your workspace is set up and waiting.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph(
        "Your CabinetFlow workspace is ready. Create a project and you'll be in the visual editor in under a minute — " +
          "start with a standard base cabinet and adjust it to your dimensions.",
      ),
    cta: { label: "Start my first design", url: input.ctaUrl },
    afterHtml:
      paragraph("Is anything preventing you from getting started? Reply to this email and I'll personally help you.") +
      FOUNDER_SIGNOFF_HTML,
    footerHtml: footer.html,
  });
  const text =
    `Hi ${name},\n\nYour CabinetFlow workspace is ready. Create a project and you'll be in the visual editor in under a minute — ` +
    `start with a standard base cabinet and adjust it to your dimensions.\n\nStart my first design: ${input.ctaUrl}\n\n` +
    `Is anything preventing you from getting started? Reply to this email and I'll personally help you.\n\n` +
    `${FOUNDER_SIGNOFF_TEXT}\n\n${footer.text}`;
  return { subject, html, text };
}

export function reminderProjectEmail(input: {
  firstName?: string | null;
  projectName: string;
  /** When false the subject uses generic wording (name may reveal client info). */
  nameSafeForSubject: boolean;
  ctaUrl: string;
} & OnboardingFooterInput): RenderedEmail {
  const name = greetingName(input.firstName);
  const project = clean(input.projectName, 120);
  const footer = onboardingFooter(input.unsubscribeUrl, input.postalAddress);
  const subject = input.nameSafeForSubject
    ? `Let's finish your ${clean(input.projectName, 40)} design`
    : "Let's finish your first design";
  const html = layout({
    preheader: "The next step is adding your first cabinet.",
    bodyHtml:
      paragraph(`Hi ${esc(name)},`) +
      paragraph(`Your ${esc(project)} project is saved and ready whenever you are.`) +
      paragraph(
        "The next step is adding your first cabinet. You can start with a standard base cabinet and customize its dimensions.",
      ),
    cta: { label: "Continue my design", url: input.ctaUrl },
    afterHtml:
      paragraph("Is anything preventing you from finishing your design? Reply to this email and I'll personally help you.") +
      FOUNDER_SIGNOFF_HTML,
    footerHtml: footer.html,
  });
  const text =
    `Hi ${name},\n\nYour ${project} project is saved and ready whenever you are.\n\n` +
    `The next step is adding your first cabinet. You can start with a standard base cabinet and customize its dimensions.\n\n` +
    `Continue my design: ${input.ctaUrl}\n\n` +
    `Is anything preventing you from finishing your design? Reply to this email and I'll personally help you.\n\n` +
    `${FOUNDER_SIGNOFF_TEXT}\n\n${footer.text}`;
  return { subject, html, text };
}
