"use client";

import { CopyIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useStripeTrigger } from "../../hooks/use-webhook-trigger";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodeId: string;
}

export const StripeTriggerDialog = ({ open, onOpenChange, nodeId }: Props) => {
  const { workflowId } = useParams<{ workflowId: string }>();
  const { url, prepare, configure } = useStripeTrigger({ workflowId, nodeId }, open);
  const [secret, setSecret] = useState("");

  const copyToClipboard = async () => {
    try {
      await navigator.clipboard.writeText(url ?? "");
      toast.success("Webhook URL copied to clipboard");
    } catch {
      toast.error("Failed to copy URL");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Stripe Trigger Configuration</DialogTitle>
          <DialogDescription>
            Stripe signs each event. Flow only accepts events signed with the secret you save here.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="webhook-url">1. Add this endpoint in Stripe, under Developers → Webhooks</Label>
            {url ? (
              <div className="flex gap-2">
                <Input id="webhook-url" value={url} readOnly className="font-mono text-sm" />
                <Button type="button" size="icon" variant="outline" onClick={copyToClipboard} aria-label="Copy URL">
                  <CopyIcon className="size-4" />
                </Button>
              </div>
            ) : (
              <Button type="button" onClick={() => prepare.mutate({ workflowId, nodeId })} disabled={prepare.isPending}>
                Create webhook URL
              </Button>
            )}
            <p className="text-xs text-muted-foreground">Save the workflow before creating the URL.</p>
          </div>

          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              configure.mutate({ workflowId, nodeId, secret }, { onSuccess: () => setSecret("") });
            }}
          >
            <Label htmlFor="signing-secret">2. Paste the signing secret Stripe shows you</Label>
            <div className="flex gap-2">
              <Input
                id="signing-secret"
                type="password"
                autoComplete="off"
                placeholder="whsec_..."
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
              <Button type="submit" disabled={!url || !secret || configure.isPending}>
                Save secret
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Stored encrypted and never shown again.</p>
          </form>

          <div className="rounded-lg bg-muted p-4 space-y-2">
            <h4 className="font-medium text-sm">Available Variables</h4>
            <ul className="text-sm text-muted-foreground space-y-1">
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{stripe.amount}}"}</code> - Payment amount
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{stripe.currency}}"}</code> - Currency code
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{stripe.customerId}}"}</code> - Customer ID
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{json stripe}}"}</code> - Full event data as JSON
              </li>
              <li>
                <code className="bg-background px-1 py-0.5 rounded">{"{{stripe.eventType}}"}</code> - Event type (e.g.,
                payment_intent.succeeded)
              </li>
            </ul>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
