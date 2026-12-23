import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useTRPC } from "@/trpc/client";

type NodeRef = { workflowId: string; nodeId: string };

/** The address shown to the user. Falls back to wherever the app is open. */
export const webhookUrl = (path: string) => `${process.env.NEXT_PUBLIC_APP_URL || window.location.origin}${path}`;

function useTriggerUrl(node: NodeRef, enabled: boolean) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  // Fails until the workflow is saved, which is expected.
  const { data } = useQuery({ ...trpc.webhooks.get.queryOptions(node), enabled, retry: false });
  const refresh = () => queryClient.invalidateQueries(trpc.webhooks.get.queryFilter(node));
  return { url: data?.path ? webhookUrl(data.path) : null, refresh };
}

export function useStripeTrigger(node: NodeRef, enabled: boolean) {
  const trpc = useTRPC();
  const { url, refresh } = useTriggerUrl(node, enabled);
  const onError = (error: { message: string }) => toast.error(error.message);
  const prepare = useMutation(trpc.webhooks.prepare.mutationOptions({ onSuccess: refresh, onError }));
  const configure = useMutation(
    trpc.webhooks.configure.mutationOptions({
      onSuccess: () => {
        toast.success("Signing secret saved");
        return refresh();
      },
      onError,
    }),
  );
  return { url, prepare, configure };
}

export function useGoogleFormTrigger(node: NodeRef, enabled: boolean) {
  const trpc = useTRPC();
  const { url, refresh } = useTriggerUrl(node, enabled);
  const createSecret = useMutation(trpc.webhooks.createGoogleFormSecret.mutationOptions({ onSuccess: refresh }));
  return { url, createSecret };
}
