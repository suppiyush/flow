import { NodeType, type Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import type { Edge, Node } from "@xyflow/react";
import { generateSlug } from "random-word-slugs";
import z from "zod";
import { PAGINATION } from "@/config/constants";
import { createExecution, dispatchExecution } from "@/engine/executions";
import { DEFAULT_OUTPUT } from "@/engine/node-config";
import { validateGraph } from "@/engine/validate";
import { prisma } from "@/lib/db";
import { createTRPCRouter, premiumProcedure, protectedProcedure } from "@/trpc/init";
import { exampleWorkflow } from "./example";

export const workflowsRouter = createTRPCRouter({
  execute: protectedProcedure
    .input(z.object({ id: z.string(), triggerNodeId: z.string().optional() }))
    .mutation(async ({ input, ctx }) => {
      const workflow = await prisma.workflow.findUniqueOrThrow({
        where: { id: input.id, userId: ctx.auth.user.id },
        include: { nodes: { where: { type: NodeType.MANUAL_TRIGGER }, orderBy: { id: "asc" } } },
      });
      const trigger = input.triggerNodeId
        ? workflow.nodes.find((n) => n.id === input.triggerNodeId)
        : workflow.nodes[0];
      if (!trigger)
        throw new TRPCError({ code: "BAD_REQUEST", message: "Add a manual trigger and save the workflow first" });

      const execution = await createExecution(prisma, { workflowId: workflow.id, triggerNodeId: trigger.id });
      if (execution.status === "FAILED") throw new TRPCError({ code: "BAD_REQUEST", message: execution.error ?? "" });
      await dispatchExecution(execution.id);
      return { id: workflow.id, name: workflow.name, executionId: execution.id };
    }),

  create: premiumProcedure.mutation(({ ctx }) => {
    return prisma.workflow.create({
      data: {
        name: generateSlug(3),
        userId: ctx.auth.user.id,
        nodes: {
          create: {
            type: NodeType.INITIAL,
            position: { x: 0, y: 0 },
            name: NodeType.INITIAL,
          },
        },
      },
    });
  }),

  /** Whether this server has the demo API the example needs. */
  hasExample: protectedProcedure.query(() => Boolean(process.env.DEMO_API_URL)),

  createExample: premiumProcedure.mutation(async ({ ctx }) => {
    if (!process.env.DEMO_API_URL)
      throw new TRPCError({ code: "BAD_REQUEST", message: "The demo API is not configured on this server" });
    const { nodes, edges } = exampleWorkflow(process.env.DEMO_API_URL);
    return prisma.$transaction(async (tx) => {
      const workflow = await tx.workflow.create({ data: { name: "example-order-check", userId: ctx.auth.user.id } });
      await tx.node.createMany({ data: nodes.map((n) => ({ ...n, name: n.type, workflowId: workflow.id })) });
      await tx.connection.createMany({
        data: edges.map((e) => ({ ...e, toInput: "target-1", workflowId: workflow.id })),
      });
      return workflow;
    });
  }),

  remove: protectedProcedure.input(z.object({ id: z.string() })).mutation(({ ctx, input }) => {
    return prisma.workflow.delete({
      where: {
        id: input.id,
        userId: ctx.auth.user.id,
      },
    });
  }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        nodes: z.array(
          z.object({
            id: z.string(),
            type: z.enum(NodeType),
            position: z.object({ x: z.number(), y: z.number() }),
            data: z.record(z.string(), z.any()),
          }),
        ),
        edges: z.array(
          z.object({
            source: z.string(),
            target: z.string(),
            sourceHandle: z.string().nullish(),
            targetHandle: z.string().nullish(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, nodes, edges } = input;
      const workflow = await prisma.workflow.findUniqueOrThrow({ where: { id, userId: ctx.auth.user.id } });

      const issues = validateGraph({
        nodes: nodes.map((n) => ({ id: n.id, type: n.type, data: n.data })),
        edges: edges.map((e) => ({ from: e.source, to: e.target, output: e.sourceHandle || DEFAULT_OUTPUT })),
      });
      if (issues.length > 0)
        throw new TRPCError({ code: "BAD_REQUEST", message: [...new Set(issues.map((i) => i.message))].join(". ") });

      await prisma.$transaction(async (tx) => {
        // Nodes keep their row between saves, because a webhook trigger's address and secret hang off it.
        await tx.connection.deleteMany({ where: { workflowId: id } });
        await tx.node.deleteMany({ where: { workflowId: id, id: { notIn: nodes.map((n) => n.id) } } });
        const existing = await tx.node.findMany({
          where: { id: { in: nodes.map((n) => n.id) } },
          select: { id: true, workflowId: true },
        });
        if (existing.some((n) => n.workflowId !== id))
          throw new TRPCError({ code: "BAD_REQUEST", message: "A node ID is already used by another workflow" });
        const existingIds = new Set(existing.map((n) => n.id));

        const row = (node: (typeof nodes)[number]) => ({
          name: node.type,
          type: node.type,
          position: node.position,
          data: node.data as Prisma.InputJsonValue,
        });
        for (const node of nodes.filter((n) => existingIds.has(n.id)))
          await tx.node.update({ where: { id: node.id }, data: row(node) });
        await tx.node.createMany({
          data: nodes.filter((n) => !existingIds.has(n.id)).map((n) => ({ id: n.id, workflowId: id, ...row(n) })),
        });
        await tx.connection.createMany({
          data: edges.map((edge) => ({
            workflowId: id,
            fromNodeId: edge.source,
            toNodeId: edge.target,
            fromOutput: edge.sourceHandle || DEFAULT_OUTPUT,
            toInput: edge.targetHandle || "target-1",
          })),
        });
        await tx.workflow.update({ where: { id }, data: { updatedAt: new Date() } });
      });
      return workflow;
    }),

  updateName: protectedProcedure
    .input(z.object({ id: z.string(), name: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      return prisma.workflow.update({
        where: {
          id: input.id,
          userId: ctx.auth.user.id,
        },
        data: {
          name: input.name,
        },
      });
    }),

  getOne: protectedProcedure.input(z.object({ id: z.string() })).query(async ({ ctx, input }) => {
    const workflow = await prisma.workflow.findUniqueOrThrow({
      where: {
        id: input.id,
        userId: ctx.auth.user.id,
      },
      include: { nodes: true, connections: true },
    });

    // Transforming Server nodes to React-flow compatible nodes
    const nodes: Node[] = workflow.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position as { x: number; y: number },
      data: (node.data as Record<string, unknown>) || {},
    }));

    const edges: Edge[] = workflow.connections.map((connection) => ({
      id: connection.id,
      source: connection.fromNodeId,
      target: connection.toNodeId,
      sourceHandle: connection.fromOutput === "main" ? DEFAULT_OUTPUT : connection.fromOutput,
      targetHandle: connection.toInput === "main" ? "target-1" : connection.toInput,
    }));

    return {
      id: workflow.id,
      name: workflow.name,
      nodes,
      edges,
    };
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
        search: z.string().default(""),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, search } = input;

      const [items, totalCount] = await Promise.all([
        prisma.workflow.findMany({
          skip: (page - 1) * pageSize,
          take: pageSize,
          where: {
            userId: ctx.auth.user.id,
            name: {
              contains: search,
              mode: "insensitive",
            },
          },
          orderBy: {
            updatedAt: "desc",
          },
        }),
        prisma.workflow.count({
          where: {
            userId: ctx.auth.user.id,
            name: {
              contains: search,
              mode: "insensitive",
            },
          },
        }),
      ]);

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
