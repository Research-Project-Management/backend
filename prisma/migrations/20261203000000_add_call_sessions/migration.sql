-- AlterEnum
ALTER TYPE "MessageType" ADD VALUE IF NOT EXISTS 'call';

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CallType" AS ENUM ('audio', 'video');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CallMode" AS ENUM ('direct', 'huddle');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "CallStatus" AS ENUM ('ringing', 'active', 'ended', 'missed', 'declined', 'busy', 'failed');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "call_sessions" (
  "id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "initiator_id" UUID NOT NULL,
  "type" "CallType" NOT NULL,
  "mode" "CallMode" NOT NULL,
  "status" "CallStatus" NOT NULL DEFAULT 'ringing',
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "answered_at" TIMESTAMPTZ(6),
  "ended_at" TIMESTAMPTZ(6),
  "duration_seconds" INTEGER,
  "end_reason" VARCHAR(64),

  CONSTRAINT "call_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "call_participants" (
  "id" UUID NOT NULL,
  "call_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "joined_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "left_at" TIMESTAMPTZ(6),

  CONSTRAINT "call_participants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "call_sessions_conversation_id_started_at_idx" ON "call_sessions"("conversation_id", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "call_sessions_status_idx" ON "call_sessions"("status");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_call_participant" ON "call_participants"("call_id", "user_id");
CREATE INDEX IF NOT EXISTS "call_participants_user_id_idx" ON "call_participants"("user_id");

-- AddForeignKey
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_initiator_id_fkey" FOREIGN KEY ("initiator_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "call_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "call_participants" ADD CONSTRAINT "call_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
