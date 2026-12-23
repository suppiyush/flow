-- CreateEnum
CREATE TYPE "NodeRunStatus" AS ENUM ('RUNNING', 'RETRYING', 'SUCCESS', 'FAILED', 'SKIPPED', 'BLOCKED');

-- DropForeignKey
ALTER TABLE "Node" DROP CONSTRAINT "Node_credentialId_fkey";

-- AlterTable
ALTER TABLE "Execution" ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "dispatchedAt" TIMESTAMP(3),
ADD COLUMN     "graph" JSONB,
ADD COLUMN     "inngestRunId" TEXT,
ADD COLUMN     "input" JSONB,
ADD COLUMN     "resumedFromId" TEXT,
ADD COLUMN     "rootId" TEXT,
ADD COLUMN     "triggerNodeId" TEXT,
ALTER COLUMN "status" SET DEFAULT 'PENDING',
ALTER COLUMN "startedAt" DROP NOT NULL,
ALTER COLUMN "startedAt" DROP DEFAULT,
ALTER COLUMN "inngestEventId" DROP NOT NULL;

-- Existing runs were created when they started
UPDATE "Execution" SET "createdAt" = "startedAt";

-- AlterTable
ALTER TABLE "Node" DROP COLUMN "credentialId";

-- CreateTable
CREATE TABLE "NodeRun" (
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "nodeType" "NodeType" NOT NULL,
    "status" "NodeRunStatus" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "output" JSONB,
    "branch" TEXT,
    "error" TEXT,
    "reused" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "NodeRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookTrigger" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookTrigger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NodeRun_executionId_nodeId_key" ON "NodeRun"("executionId", "nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookTrigger_publicId_key" ON "WebhookTrigger"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookTrigger_nodeId_key" ON "WebhookTrigger"("nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_executionId_key" ON "WebhookDelivery"("executionId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_triggerId_providerEventId_key" ON "WebhookDelivery"("triggerId", "providerEventId");

-- CreateIndex
CREATE INDEX "Connection_workflowId_idx" ON "Connection"("workflowId");

-- CreateIndex
CREATE INDEX "Connection_toNodeId_idx" ON "Connection"("toNodeId");

-- CreateIndex
CREATE INDEX "Credential_userId_type_idx" ON "Credential"("userId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "Execution_resumedFromId_key" ON "Execution"("resumedFromId");

-- CreateIndex
CREATE INDEX "Execution_workflowId_createdAt_idx" ON "Execution"("workflowId", "createdAt");

-- CreateIndex
CREATE INDEX "Execution_status_createdAt_idx" ON "Execution"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Node_workflowId_idx" ON "Node"("workflowId");

-- CreateIndex
CREATE INDEX "Workflow_userId_updatedAt_idx" ON "Workflow"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_resumedFromId_fkey" FOREIGN KEY ("resumedFromId") REFERENCES "Execution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NodeRun" ADD CONSTRAINT "NodeRun_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookTrigger" ADD CONSTRAINT "WebhookTrigger_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_triggerId_fkey" FOREIGN KEY ("triggerId") REFERENCES "WebhookTrigger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE CASCADE ON UPDATE CASCADE;

