import { useAtomValue } from "jotai";
import { PlayIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useExecuteWorkflow } from "@/features/workflows/hooks/use-workflows";
import { useSaveWorkflow } from "../hooks/use-save-workflow";
import { hasUnsavedChangesAtom } from "../store/atoms";

/** A run always uses the saved version, so unsaved changes are saved first. */
export const ExecuteWorkflowButton = ({ workflowId }: { workflowId: string }) => {
  const executeWorkflow = useExecuteWorkflow();
  const { save, isPending: isSaving } = useSaveWorkflow(workflowId);
  const hasUnsavedChanges = useAtomValue(hasUnsavedChangesAtom);

  const handleExecute = async () => {
    if (hasUnsavedChanges && !(await save())) return;
    executeWorkflow.mutate({ id: workflowId });
  };

  return (
    <div className="flex items-center gap-2">
      <Button size="lg" onClick={handleExecute} disabled={executeWorkflow.isPending || isSaving}>
        <PlayIcon className="size-4" />
        {hasUnsavedChanges ? "Save and run" : "Run workflow"}
      </Button>
      {executeWorkflow.data && (
        <Button size="lg" variant="outline" asChild>
          <Link href={`/executions/${executeWorkflow.data.executionId}`}>View run</Link>
        </Button>
      )}
    </div>
  );
};
