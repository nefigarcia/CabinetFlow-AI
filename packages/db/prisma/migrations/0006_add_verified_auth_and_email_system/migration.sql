-- Migration: verified registration, Google sign-in, password reset,
-- session versioning, onboarding email queue, delivery webhooks,
-- persistent rate limiting and server-side product activity.
--
-- Hand-authored (Path B — see packages/db/MIGRATIONS.md). Generated with
-- `prisma migrate diff --from-schema-datamodel <0005 schema>
--  --to-schema-datamodel schema.prisma --script` (offline, no DB access),
-- then reviewed line-by-line and adjusted to repo conventions:
--   · VARCHAR(191) for id / FK columns.
--   · DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci.
--   · LONGTEXT for the one Prisma `Json` column (product_events.metadata),
--     matching the schema-wide Json↔LONGTEXT convention.
--   · ON UPDATE CASCADE on every FK.
--
-- ADDITIVE ONLY. No DROP, no data rewrite, no backfill:
--   · users.password_hash becomes NULLABLE (Google-only accounts). Every
--     existing row keeps its hash; widening NOT NULL → NULL cannot fail.
--   · users gets 6 new columns. session_version defaults to 0, which is
--     exactly what legacy tokens (no `sv` claim) are treated as, so every
--     existing session keeps working.
--   · email_verified_at stays NULL for every historical account — they
--     are NOT marked verified without proof; the app shows a verification
--     banner instead and they can still sign in.
--   · onboarding_emails_enrolled_at stays NULL for historical accounts,
--     so none of them are enrolled in onboarding emails.
--   · organizations.activated_at stays NULL for historical orgs.
--   · 9 new tables.
--
-- Email normalization pre-flight (read-only, run before deploying):
--   SELECT LOWER(TRIM(email)) AS e, COUNT(*) FROM users
--   GROUP BY e HAVING COUNT(*) > 1;
-- Expected: zero rows. users.email is already UNIQUE under the
-- case-insensitive, PAD SPACE utf8mb4_unicode_ci collation, so case and
-- trailing-space collisions cannot exist; this query also covers leading
-- whitespace. This migration adds NO new uniqueness on users.email and
-- does not rewrite stored emails; the application looks users up by the
-- normalized (trim + lowercase) form, which the collation matches.
--
-- Rollback: see the "Rollback note" at the bottom of this file.

-- AlterTable
ALTER TABLE `organizations` ADD COLUMN `activated_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `email_verified_at` DATETIME(3) NULL,
    ADD COLUMN `last_active_at` DATETIME(3) NULL,
    ADD COLUMN `onboarding_emails_enrolled_at` DATETIME(3) NULL,
    ADD COLUMN `onboarding_emails_opt_out_at` DATETIME(3) NULL,
    ADD COLUMN `session_version` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `signup_method` VARCHAR(16) NULL,
    MODIFY `password_hash` VARCHAR(255) NULL;

-- CreateTable
CREATE TABLE `auth_identities` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(32) NOT NULL,
    `provider_account_id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_used_at` DATETIME(3) NULL,

    UNIQUE INDEX `auth_identities_provider_provider_account_id_key`(`provider`, `provider_account_id`),
    UNIQUE INDEX `auth_identities_user_id_provider_key`(`user_id`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `pending_registrations` (
    `id` VARCHAR(191) NOT NULL,
    `client_token_hash` CHAR(64) NOT NULL,
    `email` VARCHAR(255) NOT NULL,
    `method` VARCHAR(16) NOT NULL,
    `password_hash` VARCHAR(255) NULL,
    `first_name` VARCHAR(100) NULL,
    `last_name` VARCHAR(100) NULL,
    `org_name` VARCHAR(255) NULL,
    `google_sub` VARCHAR(191) NULL,
    `email_trusted` BOOLEAN NOT NULL DEFAULT false,
    `expires_at` DATETIME(3) NOT NULL,
    `completed_at` DATETIME(3) NULL,
    `completed_user_id` VARCHAR(191) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `pending_registrations_client_token_hash_key`(`client_token_hash`),
    INDEX `pending_registrations_email_idx`(`email`),
    INDEX `pending_registrations_google_sub_idx`(`google_sub`),
    INDEX `pending_registrations_expires_at_idx`(`expires_at`),
    INDEX `pending_registrations_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_verification_challenges` (
    `id` VARCHAR(191) NOT NULL,
    `purpose` VARCHAR(32) NOT NULL,
    `pending_registration_id` VARCHAR(191) NULL,
    `user_id` VARCHAR(191) NULL,
    `email` VARCHAR(255) NOT NULL,
    `code_hash` CHAR(64) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `invalidated_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `email_verification_challenges_pending_registration_id_idx`(`pending_registration_id`),
    INDEX `email_verification_challenges_user_id_idx`(`user_id`),
    INDEX `email_verification_challenges_email_purpose_idx`(`email`, `purpose`),
    INDEX `email_verification_challenges_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `password_reset_tokens` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `invalidated_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `password_reset_tokens_token_hash_key`(`token_hash`),
    INDEX `password_reset_tokens_user_id_idx`(`user_id`),
    INDEX `password_reset_tokens_expires_at_idx`(`expires_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_jobs` (
    `id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NULL,
    `to_email` VARCHAR(255) NOT NULL,
    `template` VARCHAR(48) NOT NULL,
    `category` VARCHAR(16) NOT NULL,
    `dedupe_key` VARCHAR(191) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `scheduled_at` DATETIME(3) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `max_attempts` INTEGER NOT NULL DEFAULT 5,
    `locked_at` DATETIME(3) NULL,
    `locked_by` VARCHAR(64) NULL,
    `last_error` VARCHAR(500) NULL,
    `skip_reason` VARCHAR(64) NULL,
    `variant` VARCHAR(32) NULL,
    `provider_message_id` VARCHAR(191) NULL,
    `sent_at` DATETIME(3) NULL,
    `delivery_status` VARCHAR(24) NULL,
    `delivery_status_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `email_jobs_dedupe_key_key`(`dedupe_key`),
    INDEX `email_jobs_status_scheduled_at_idx`(`status`, `scheduled_at`),
    INDEX `email_jobs_user_id_idx`(`user_id`),
    INDEX `email_jobs_provider_message_id_idx`(`provider_message_id`),
    INDEX `email_jobs_template_status_idx`(`template`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_events` (
    `id` VARCHAR(191) NOT NULL,
    `provider_event_id` VARCHAR(191) NOT NULL,
    `type` VARCHAR(48) NOT NULL,
    `provider_message_id` VARCHAR(191) NULL,
    `email_job_id` VARCHAR(191) NULL,
    `email` VARCHAR(255) NULL,
    `detail` VARCHAR(255) NULL,
    `occurred_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `email_events_provider_event_id_key`(`provider_event_id`),
    INDEX `email_events_provider_message_id_idx`(`provider_message_id`),
    INDEX `email_events_email_job_id_idx`(`email_job_id`),
    INDEX `email_events_type_occurred_at_idx`(`type`, `occurred_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `email_suppressions` (
    `id` VARCHAR(191) NOT NULL,
    `email` VARCHAR(255) NOT NULL,
    `reason` VARCHAR(32) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `email_suppressions_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rate_limit_buckets` (
    `bucket_key` VARCHAR(191) NOT NULL,
    `window_start` DATETIME(3) NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `rate_limit_buckets_updated_at_idx`(`updated_at`),
    PRIMARY KEY (`bucket_key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `product_events` (
    `id` VARCHAR(191) NOT NULL,
    `type` VARCHAR(48) NOT NULL,
    `user_id` VARCHAR(191) NULL,
    `org_id` VARCHAR(191) NULL,
    `dedupe_key` VARCHAR(191) NULL,
    `metadata` LONGTEXT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `product_events_dedupe_key_key`(`dedupe_key`),
    INDEX `product_events_type_created_at_idx`(`type`, `created_at`),
    INDEX `product_events_user_id_type_idx`(`user_id`, `type`),
    INDEX `product_events_org_id_type_idx`(`org_id`, `type`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `users_created_at_idx` ON `users`(`created_at`);

-- AddForeignKey
ALTER TABLE `auth_identities` ADD CONSTRAINT `auth_identities_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `email_verification_challenges` ADD CONSTRAINT `email_verification_challenges_pending_registration_id_fkey` FOREIGN KEY (`pending_registration_id`) REFERENCES `pending_registrations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `email_verification_challenges` ADD CONSTRAINT `email_verification_challenges_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `password_reset_tokens` ADD CONSTRAINT `password_reset_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `email_jobs` ADD CONSTRAINT `email_jobs_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `email_events` ADD CONSTRAINT `email_events_email_job_id_fkey` FOREIGN KEY (`email_job_id`) REFERENCES `email_jobs`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── Rollback note ──────────────────────────────────────────────────────────
-- Preferred: compensating forward migration (only after the application
-- code that uses these tables has been rolled back):
--   DROP TABLE `email_events`; DROP TABLE `email_jobs`;
--   DROP TABLE `email_verification_challenges`;
--   DROP TABLE `pending_registrations`; DROP TABLE `password_reset_tokens`;
--   DROP TABLE `auth_identities`; DROP TABLE `email_suppressions`;
--   DROP TABLE `rate_limit_buckets`; DROP TABLE `product_events`;
--   DROP INDEX `users_created_at_idx` ON `users`;
--   ALTER TABLE `users` DROP COLUMN `email_verified_at`, ... (6 columns);
--   ALTER TABLE `organizations` DROP COLUMN `activated_at`;
-- Restoring `users.password_hash` to NOT NULL is only possible once no
-- Google-only (NULL hash) accounts exist — they must be deleted or given
-- a password first. The old application code does not need NOT NULL to
-- run, so leaving the column nullable is the safe rollback default.
