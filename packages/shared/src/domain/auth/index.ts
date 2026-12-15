// Public API for account flows (registration, verification, Google sign-in,
// password reset) and onboarding-email decisions. Pure — no Prisma, no
// crypto, no network — so the web app can import the same schemas.

export { isGoogleAuthoritativeEmail, maskEmail, normalizeEmail } from "./email";

export {
  ACTIVITY_EVENTS,
  EMAIL_CTA_SOURCES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  VERIFICATION_CODE_LENGTH,
  accountEmailCodeRequestSchema,
  activityRequestSchema,
  emailSchema,
  forgotPasswordRequestSchema,
  googleCompleteRequestSchema,
  googleCredentialRequestSchema,
  orgNameSchema,
  passwordSchema,
  registerRequestSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  unsubscribeRequestSchema,
  verificationCodeSchema,
  verifyEmailRequestSchema,
  type ActivityEvent,
  type EmailCtaSource,
  type GoogleCompleteRequestInput,
  type RegisterRequestInput,
  type ResetPasswordRequestInput,
  type VerifyEmailRequestInput,
} from "./schemas";

export { safeReturnTo } from "./return-to";

export {
  decideOnboardingReminder,
  isSubjectSafeProjectName,
  onboardingEmailBlockReason,
  type OnboardingEligibilityInput,
  type OnboardingEmailSkipReason,
  type ReminderDecision,
  type ReminderProject,
} from "./reminder";

export {
  deliveryStatusFromEventType,
  isPermanentBounce,
  nextDeliveryStatus,
  type DeliveryStatus,
} from "./delivery";

export {
  computeRetentionMetrics,
  utcDay,
  type Rate,
  type RetentionCohortRow,
  type RetentionMetrics,
} from "./retention";
