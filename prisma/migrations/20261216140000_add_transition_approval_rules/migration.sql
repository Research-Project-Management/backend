-- Approval is a gate on a Work Item state transition, not a new board state.
CREATE TYPE "WorkItemApprovalStatus" AS ENUM (
  'pending',
  'approved',
  'changes_requested',
  'rejected'
);

CREATE TABLE "transition_approval_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "space_id" UUID NOT NULL,
  "from_state_id" UUID NOT NULL,
  "to_state_id" UUID NOT NULL,
  "approver_role" TEXT,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "transition_approval_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "transition_approval_rules_from_state_id_fkey"
    FOREIGN KEY ("from_state_id") REFERENCES "work_item_states"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "transition_approval_rules_to_state_id_fkey"
    FOREIGN KEY ("to_state_id") REFERENCES "work_item_states"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "work_item_approval_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "work_item_id" UUID NOT NULL,
  "rule_id" UUID NOT NULL,
  "from_state_id" UUID NOT NULL,
  "to_state_id" UUID NOT NULL,
  "requested_by_id" UUID NOT NULL,
  "decided_by_id" UUID,
  "status" "WorkItemApprovalStatus" NOT NULL DEFAULT 'pending',
  "decision_note" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  "decided_at" TIMESTAMPTZ(6),
  CONSTRAINT "work_item_approval_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "work_item_approval_requests_work_item_id_fkey"
    FOREIGN KEY ("work_item_id") REFERENCES "work_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "work_item_approval_requests_rule_id_fkey"
    FOREIGN KEY ("rule_id") REFERENCES "transition_approval_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "work_item_approval_requests_from_state_id_fkey"
    FOREIGN KEY ("from_state_id") REFERENCES "work_item_states"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "work_item_approval_requests_to_state_id_fkey"
    FOREIGN KEY ("to_state_id") REFERENCES "work_item_states"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "uq_transition_approval_rule_route"
  ON "transition_approval_rules"("space_id", "from_state_id", "to_state_id");
CREATE INDEX "idx_transition_approval_rules_space_enabled"
  ON "transition_approval_rules"("space_id", "enabled");
CREATE INDEX "idx_work_item_approval_requests_item_status"
  ON "work_item_approval_requests"("work_item_id", "status");
CREATE INDEX "idx_work_item_approval_requests_rule_status"
  ON "work_item_approval_requests"("rule_id", "status");
