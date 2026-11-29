-- Admin console sign-in moves off Supabase Auth, which went away when the Supabase
-- project was paused on 2026-11-26. Additive only: two new tables, nothing existing
-- changes. Accounts are loaded separately (scripts/set-admin-password.ts or an
-- import of the old Supabase hashes); no credential lives in this file.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE "admin_users" (
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("email")
);

CREATE TABLE "admin_sessions" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "email" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "admin_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_sessions_token_hash_key" ON "admin_sessions"("token_hash");

CREATE INDEX "admin_sessions_email_idx" ON "admin_sessions"("email");

ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_email_fkey" FOREIGN KEY ("email") REFERENCES "admin_users"("email") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
