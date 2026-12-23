"use client";

import { CopyIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useGoogleFormTrigger, webhookUrl } from "../../hooks/use-webhook-trigger";
import { generateGoogleFormScript } from "./utils";

interface GoogleFormTriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodeId: string;
}

export const GoogleFormTriggerDialog = ({ open, onOpenChange, nodeId }: GoogleFormTriggerDialogProps) => {
  const { workflowId } = useParams<{ workflowId: string }>();
  const { url, createSecret } = useGoogleFormTrigger({ workflowId, nodeId }, open);

  const copyScript = async () => {
    try {
      const { path, secret } = await createSecret.mutateAsync({ workflowId, nodeId });
      await navigator.clipboard.writeText(generateGoogleFormScript(webhookUrl(path), secret));
      toast.success("Script copied to clipboard");
    } catch {
      toast.error("Could not create the script. Save the workflow first.");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Google Form Trigger Configuration</DialogTitle>
          <DialogDescription>
            Add a small script to your form. It signs each response, and Flow only accepts signed ones.
          </DialogDescription>
        </DialogHeader>
        <div className="rounded-lg bg-muted p-4 space-y-2">
          <h4 className="font-medium text-sm">Setup Instructions:</h4>
          <ol className="text-sm text-muted-foreground space-y-1 list-decimal list-inside">
            <li>Save this workflow, then copy the script below</li>
            <li>In your form, open the three dots menu → Apps Script</li>
            <li>Replace everything there with the script and save</li>
            <li>Open Triggers → Add Trigger</li>
            <li>Choose: From form → On form submit → Save</li>
          </ol>
        </div>
        <div className="rounded-lg bg-muted p-4 space-y-3">
          <h4 className="font-medium text-sm">Google Apps Script:</h4>
          <Button type="button" variant="outline" onClick={copyScript} disabled={createSecret.isPending}>
            <CopyIcon className="size-4 mr-2" />
            {url ? "Copy a new script" : "Copy Google Apps Script"}
          </Button>
          <p className="text-xs text-muted-foreground">
            The script contains a secret, so don't share it.
            {url && " Copying a new one replaces the secret, and the script you installed before stops working."}
          </p>
          <div className="rounded-lg bg-muted p-4 space-y-2">
            <h4 className="font-medium text-sm">Available Variables</h4>
            <ul className="text-sm text-muted-foreground space-y-1">
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{googleForm.respondentEmail}}"}</code>-
                Respondent's email
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{googleForm.responses['Question Name']}}"}</code>
                - Specific answer
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{json googleForm.responses}}"}</code> - All
                responses as JSON
              </li>
            </ul>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
