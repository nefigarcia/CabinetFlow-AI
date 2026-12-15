import { z } from "zod";

// Request schemas for the account flows. Shared so the web forms and the
// API validate with exactly the same rules. The API remains authoritative.

export const PASSWORD_MIN_LENGTH = 8;
// bcrypt only reads the first 72 bytes; 128 chars is a generous UI cap and
// the hash input is what it always was for existing passwords.
export const PASSWORD_MAX_LENGTH = 128;

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `Password must be at most ${PASSWORD_MAX_LENGTH} characters`);

export const emailSchema = z
  .string()
  .trim()
  .min(1, "Email is required")
  .max(255, "Email is too long")
  .email("Invalid email address");

export const VERIFICATION_CODE_LENGTH = 6;
export const verificationCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code");

const nameSchema = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(100);

export const orgNameSchema = z
  .string()
  .trim()
  .min(2, "Company name must be at least 2 characters")
  .max(255);

export const registerRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  firstName: nameSchema("First name"),
  lastName: nameSchema("Last name"),
  orgName: orgNameSchema,
});

/** Opaque token returned by register / Google start. Never an email. */
const flowTokenSchema = z.string().min(20).max(200);

export const verifyEmailRequestSchema = z.object({
  registrationToken: flowTokenSchema,
  code: verificationCodeSchema,
});

export const resendVerificationRequestSchema = z.object({
  registrationToken: flowTokenSchema,
});

export const googleCredentialRequestSchema = z.object({
  credential: z.string().min(20).max(4096),
  nonceToken: z.string().min(20).max(500),
});

export const googleCompleteRequestSchema = z.object({
  registrationToken: flowTokenSchema,
  firstName: nameSchema("First name"),
  lastName: nameSchema("Last name"),
  orgName: orgNameSchema,
  /** Required only when Google is not authoritative for the mailbox. */
  code: verificationCodeSchema.optional(),
});

export const forgotPasswordRequestSchema = z.object({
  email: emailSchema,
});

export const resetPasswordRequestSchema = z
  .object({
    token: z.string().min(40).max(200),
    password: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });

export const accountEmailCodeRequestSchema = z.object({
  code: verificationCodeSchema,
});

export const unsubscribeRequestSchema = z.object({
  token: z.string().min(20).max(500),
});

export const ACTIVITY_EVENTS = [
  "app_open",
  "onboarding_viewed",
  "editor_opened",
  "email_cta_clicked",
] as const;
export type ActivityEvent = (typeof ACTIVITY_EVENTS)[number];

export const EMAIL_CTA_SOURCES = ["welcome", "onboarding_reminder"] as const;
export type EmailCtaSource = (typeof EMAIL_CTA_SOURCES)[number];

export const activityRequestSchema = z.object({
  event: z.enum(ACTIVITY_EVENTS).default("app_open"),
  source: z.enum(EMAIL_CTA_SOURCES).optional(),
});

export type RegisterRequestInput = z.infer<typeof registerRequestSchema>;
export type VerifyEmailRequestInput = z.infer<typeof verifyEmailRequestSchema>;
export type GoogleCompleteRequestInput = z.infer<typeof googleCompleteRequestSchema>;
export type ResetPasswordRequestInput = z.infer<typeof resetPasswordRequestSchema>;
