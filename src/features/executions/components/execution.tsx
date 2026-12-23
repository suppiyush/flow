"use client";

import { ExecutionStatus, type NodeRunStatus } from "@prisma/client";
import { formatDistanceToNow } from "date-fns";
import { CheckCircle2Icon, ClockIcon, Loader2Icon, XCircleIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useResumeExecution, useSuspenseExecution } from "@/features/executions/hooks/use-executions";

const getStatusIcon = (status: ExecutionStatus) => {
  switch (status) {
    case ExecutionStatus.SUCCESS:
      return <CheckCircle2Icon className="size-5 text-green-600" />;
    case ExecutionStatus.FAILED:
      return <XCircleIcon className="size-5 text-red-600" />;
    case ExecutionStatus.RUNNING:
      return <Loader2Icon className="size-5 text-blue-600 animate-spin" />;
    default:
      return <ClockIcon className="size-5 text-muted-foreground" />;
  }
};

const nodeStatusStyle: Record<NodeRunStatus, string> = {
  RUNNING: "text-blue-600",
  RETRYING: "text-amber-700 dark:text-amber-400",
  SUCCESS: "text-green-700 dark:text-green-400",
  FAILED: "text-red-700 dark:text-red-400",
  SKIPPED: "text-muted-foreground",
  BLOCKED: "text-muted-foreground",
};

const milliseconds = (from: Date | null, to: Date | null) =>
  from && to ? `${new Date(to).getTime() - new Date(from).getTime()} ms` : "–";

const formatStatus = (status: string) => {
  return status.charAt(0) + status.slice(1).toLowerCase().replaceAll("_", " ");
};

export const ExecutionView = ({ executionId }: { executionId: string }) => {
  const { data: execution } = useSuspenseExecution(executionId);
  const resume = useResumeExecution();
  const started = execution.startedAt ?? execution.createdAt;
  const [showStackTrace, setShowStackTrace] = useState(false);

  const duration = execution.completedAt
    ? Math.round((new Date(execution.completedAt).getTime() - new Date(started).getTime()) / 1000)
    : null;

  return (
    <Card className="shadow-none">
      <CardHeader>
        <div className="flex items-center gap-3">
          {getStatusIcon(execution.status)}
          <div>
            <CardTitle>{formatStatus(execution.status)}</CardTitle>
            <CardDescription>Execution for {execution.workflow.name}</CardDescription>
          </div>
          {execution.canResume && (
            <Button className="ml-auto" disabled={resume.isPending} onClick={() => resume.mutate({ id: execution.id })}>
              Resume from failed node
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm font-medium text-muted-foreground">Workflow</p>
            <Link prefetch className="text-sm hover:underline text-primary" href={`/workflows/${execution.workflowId}`}>
              {execution.workflow.name}
            </Link>
          </div>

          <div>
            <p className="text-sm font-medium text-muted-foreground">Status</p>
            <p className="text-sm">{formatStatus(execution.status)}</p>
          </div>

          <div>
            <p className="text-sm font-medium text-muted-foreground">Started</p>
            <p className="text-sm">{formatDistanceToNow(started, { addSuffix: true })}</p>
          </div>

          {execution.completedAt ? (
            <div>
              <p className="text-sm font-medium text-muted-foreground">Completed</p>
              <p className="text-sm">{formatDistanceToNow(execution.completedAt, { addSuffix: true })}</p>
            </div>
          ) : null}

          {duration !== null ? (
            <div>
              <p className="text-sm font-medium text-muted-foreground">Duration</p>
              <p className="text-sm">{duration}s</p>
            </div>
          ) : null}

          {execution.resumedFromId && (
            <div>
              <p className="text-sm font-medium text-muted-foreground">Resumed from</p>
              <Link className="text-sm hover:underline text-primary" href={`/executions/${execution.resumedFromId}`}>
                The failed run
              </Link>
            </div>
          )}
          {execution.resumedBy && (
            <div>
              <p className="text-sm font-medium text-muted-foreground">Resumed as</p>
              <Link className="text-sm hover:underline text-primary" href={`/executions/${execution.resumedBy.id}`}>
                A newer run
              </Link>
            </div>
          )}
        </div>

        {execution.nodeRuns.length > 0 && (
          <div className="mt-6 space-y-2">
            <p className="text-sm font-medium">Nodes</p>
            <ul className="divide-y rounded-md border">
              {execution.nodeRuns.map((run) => (
                <li key={run.id} className="space-y-2 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="font-medium">{run.variableName || formatStatus(run.nodeType)}</span>
                    <span className="text-xs text-muted-foreground">{formatStatus(run.nodeType)}</span>
                    <span className={`ml-auto font-medium ${nodeStatusStyle[run.status]}`}>
                      {formatStatus(run.status)}
                      {run.branch && ` (${run.branch})`}
                      {run.reused && ", reused"}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {run.status === "SKIPPED" && "The condition chose the other branch."}
                    {run.status === "BLOCKED" && "Did not run because an earlier node failed."}
                    {run.startedAt &&
                      `${milliseconds(run.startedAt, run.completedAt)}, ${run.attempts} ${run.attempts === 1 ? "attempt" : "attempts"}`}
                  </p>
                  {run.error && <p className="font-mono text-xs text-red-700 dark:text-red-400">{run.error}</p>}
                  {run.output !== null && (
                    <details>
                      <summary className="cursor-pointer text-xs text-muted-foreground">Output</summary>
                      <pre className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 text-xs">
                        {JSON.stringify(run.output, null, 2)}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {execution.error && (
          <div className="mt-6 p-4 bg-red-50 rounded-md space-y-3">
            <div>
              <p className="text-sm font-medium text-red-900 mb-2">Error</p>
              <p className="text-sm text-red-800 font-mono">{execution.error}</p>
            </div>

            {execution.errorStack && (
              <Collapsible open={showStackTrace} onOpenChange={setShowStackTrace}>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm" className="text-red-900 hover:bg-red-100">
                    {showStackTrace ? "Hide stack trace" : "Show stack trace"}
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre className="text-xs font-mono text-red-800 overflow-auto mt-2 p-2 bg-red-100">
                    {execution.errorStack}
                  </pre>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        )}

        {execution.output && (
          <div className="mt-6 p-4 bg-muted rounded-md">
            <p className="text-sm font-medium mb-2">Output</p>
            <pre className="text-xs font-mono overflow-auto">{JSON.stringify(execution.output, null, 2)}</pre>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
