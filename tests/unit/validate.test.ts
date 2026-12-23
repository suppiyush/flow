import { describe, expect, it } from "vitest";
import { evaluateCondition } from "@/engine/condition";
import { renderTemplate } from "@/engine/template";
import { type ConfiguredGraph, validateGraph } from "@/engine/validate";

const http = (id: string, variableName = id) => ({
  id,
  type: "HTTP_REQUEST",
  data: { variableName, endpoint: "https://example.com", method: "GET" },
});
const trigger = { id: "t", type: "MANUAL_TRIGGER", data: {} };
const edge = (from: string, to: string, output = "source-1") => ({ from, to, output });
const messages = (g: ConfiguredGraph) =>
  validateGraph(g)
    .map((i) => i.message)
    .join("; ");

describe("validateGraph", () => {
  it("accepts a valid graph with a loose node", () => {
    expect(validateGraph({ nodes: [trigger, http("a"), http("loose")], edges: [edge("t", "a")] })).toEqual([]);
  });

  it.each([
    ["loops", { nodes: [http("a"), http("b")], edges: [edge("a", "b"), edge("b", "a")] }, "loop"],
    ["self connections", { nodes: [http("a")], edges: [edge("a", "a")] }, "loop"],
    ["nodes from elsewhere", { nodes: [http("a")], edges: [edge("a", "other")] }, "not in this workflow"],
    ["edges into triggers", { nodes: [trigger, http("a")], edges: [edge("a", "t")] }, "incoming connection"],
    ["unknown outputs", { nodes: [http("a"), http("b")], edges: [edge("a", "b", "true")] }, "no output"],
    ["repeated names", { nodes: [http("a", "x"), http("b", "x")], edges: [] }, "variable name"],
    ["reserved names", { nodes: [http("a", "stripe")], edges: [] }, "reserved"],
    ["unknown types", { nodes: [{ id: "a", type: "constructor", data: {} }], edges: [] }, "Unknown node type"],
    [
      "incomplete nodes",
      { nodes: [{ id: "a", type: "HTTP_REQUEST", data: { variableName: "a" } }], edges: [] },
      "URL is required",
    ],
  ] as [string, ConfiguredGraph, string][])("rejects %s", (_name, graph, expected) => {
    expect(messages(graph)).toContain(expected);
  });

  it.each([
    "https://example.com/services/x",
    "http://hooks.slack.com/services/x",
    "https://hooks.slack.com.evil.test/x",
    "https://hooks.slack.com@evil.test/x",
    "https://hooks.slack.com:8443/x",
  ])("rejects %s as a Slack webhook", (webhookUrl) => {
    const node = { id: "s", type: "SLACK", data: { variableName: "s", content: "hi", webhookUrl } };
    expect(messages({ nodes: [node], edges: [] })).toContain("Slack webhook URL");
  });
});

it("rejects a template that cannot be parsed, both when saving and when running", () => {
  const body = '{"n":{{a}}}';
  const node = { ...http("a"), data: { ...http("a").data, method: "POST", body } };
  expect(messages({ nodes: [node], edges: [] })).toContain("put a space between them");
  expect(() => renderTemplate(body, {})).toThrow(expect.objectContaining({ name: "NodeError", retryable: false }));
});

describe("renderTemplate", () => {
  const name = 'Tom & "Jerry"\n';

  it("leaves text and URLs unchanged", () => {
    expect(renderTemplate("{{name}}", { name })).toBe(name);
    expect(renderTemplate("http://x/?{{q}}", { q: "a=1&b=2" })).toBe("http://x/?a=1&b=2");
    expect(renderTemplate("http://x/?q={{encode q}}", { q: "a=1&b" })).toBe("http://x/?q=a%3D1%26b");
  });

  it("keeps JSON bodies valid", () => {
    const body =
      '{"name":"{{name}}","n":{{n}},"all":{{json o}},"list":[{{#each xs}}"{{this}}"{{#unless @last}},{{/unless}}{{/each}}]}';
    const context = { name, n: 3, o: { a: [name] }, xs: ['"', "b"] };
    expect(JSON.parse(renderTemplate(body, context, "json"))).toEqual({
      name,
      n: 3,
      all: { a: [name] },
      list: ['"', "b"],
    });
  });
});

describe("evaluateCondition", () => {
  it("compares text and numbers", () => {
    expect(evaluateCondition("10", "greater_than", "9")).toBe(true);
    expect(evaluateCondition("10", "less_than", "9")).toBe(false);
    expect(evaluateCondition("a", "equals", "a")).toBe(true);
    expect(evaluateCondition(" ", "is_empty", "")).toBe(true);
    expect(evaluateCondition("abc", "contains", "b")).toBe(true);
  });

  it("fails clearly instead of comparing text as numbers", () => {
    expect(() => evaluateCondition("ten", "greater_than", "9")).toThrow("not a number");
    expect(() => evaluateCondition("", "less_than", "9")).toThrow("not a number");
  });
});
