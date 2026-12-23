import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTRPC } from "@/trpc/client";
import { useExecutionParams } from "./use-execution-params";

export const useSuspenseExecutions = () => {
  const trpc = useTRPC();
  const [params] = useExecutionParams();
  return useSuspenseQuery(trpc.executions.getMany.queryOptions(params));
};

export const useSuspenseExecution = (id: string) => {
  const trpc = useTRPC();
  return useSuspenseQuery({
    ...trpc.executions.getOne.queryOptions({ id }),
    // Refresh while the run is still going.
    refetchInterval: ({ state }) => (["PENDING", "RUNNING"].includes(state.data?.status ?? "") ? 1000 : false),
  });
};

export const useResumeExecution = () => {
  const trpc = useTRPC();
  const router = useRouter();
  return useMutation(
    trpc.executions.resume.mutationOptions({
      onSuccess: ({ id }) => router.push(`/executions/${id}`),
      onError: (error) => toast.error(error.message),
    }),
  );
};
