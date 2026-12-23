-- PostgreSQL cannot use a new enum value in the transaction that adds it, so these come first.
-- AlterEnum
ALTER TYPE "ExecutionStatus" ADD VALUE 'PENDING';

-- AlterEnum
ALTER TYPE "NodeType" ADD VALUE 'CONDITION';
