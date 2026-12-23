import { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import z from "zod";
import { PAGINATION } from "@/config/constants";
import { dispatchExecution, ResumeError, resumeExecution } from "@/engine/executions";
import type { ConfiguredGraph } from "@/engine/validate";
import { prisma } from "@/lib/db";
import { createTRPCRouter, protectedProcedure } from "@/trpc/init";

export const executionsRouter = createTRPCRouter({
  getOne: protectedProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const { graph, ...execution } = await prisma.execution.findUniqueOrThrow({
      where: { id: input.id, workflow: { userId: ctx.auth.user.id } },
      include: {
        workflow: { select: { id: true, name: true } },
        nodeRuns: { orderBy: [{ startedAt: { sort: "asc", nulls: "last" } }, { id: "asc" }] },
        resumedBy: { select: { id: true } },
      },
    });
    // Only names, because node settings can contain webhook URLs.
    const nodes = (graph as unknown as ConfiguredGraph | null)?.nodes ?? [];
    const names = Object.fromEntries(nodes.map((n) => [n.id, String(n.data.variableName ?? "")]));
    return {
      ...execution,
      canResume: execution.status === "FAILED" && Boolean(graph && execution.startedAt) && !execution.resumedBy,
      nodeRuns: execution.nodeRuns.map((run) => ({ ...run, variableName: names[run.nodeId] ?? "" })),
    };
  }),

  /** Continues a failed run from the nodes that did not finish. */
  resume: protectedProcedure.input(z.object({ id: z.string() })).mutation(async ({ ctx, input }) => {
    try {
      const next = await resumeExecution(input.id, ctx.auth.user.id);
      await dispatchExecution(next.id);
      return { id: next.id };
    } catch (error) {
      if (error instanceof ResumeError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
      throw error;
    }
  }),

  getMany: protectedProcedure
    .input(
      z.object({
        page: z.number().default(PAGINATION.DEFAULT_PAGE),
        pageSize: z
          .number()
          .min(PAGINATION.MIN_PAGE_SIZE)
          .max(PAGINATION.MAX_PAGE_SIZE)
          .default(PAGINATION.DEFAULT_PAGE_SIZE),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize } = input;

      const executionArgs = Prisma.validator<Prisma.ExecutionFindManyArgs>()({
        skip: (page - 1) * pageSize,
        take: pageSize,
        where: {
          workflow: {
            userId: ctx.auth.user.id,
          },
        },
        orderBy: {
          createdAt: "desc",
        },
        select: {
          id: true,
          status: true,
          createdAt: true,
          startedAt: true,
          completedAt: true,
          workflowId: true,
          workflow: { select: { id: true, name: true } },
        },
      });

      const items = await prisma.execution.findMany(executionArgs);

      const totalCount = await prisma.execution.count({
        where: {
          workflow: {
            userId: ctx.auth.user.id,
          },
        },
      });

      const totalPages = Math.ceil(totalCount / pageSize);
      const hasNextPage = page < totalPages;
      const hasPreviousPage = page > 1;

      return {
        items,
        page,
        pageSize,
        totalCount,
        totalPages,
        hasNextPage,
        hasPreviousPage,
      };
    }),
});
