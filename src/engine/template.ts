import Handlebars from "handlebars";
import { NodeError } from "./errors";

/**
 * Handlebars escapes HTML by default, which corrupts URLs, JSON and prompts.
 * - "text": values are inserted unchanged.
 * - "json": values are escaped for use inside a JSON string, so a quote cannot break the body.
 */
export type TemplateMode = "text" | "json";

const engine = Handlebars.create();

engine.registerHelper("json", (value) => new engine.SafeString(JSON.stringify(value, null, 2) ?? "null"));
engine.registerHelper("encode", (value) => new engine.SafeString(encodeURIComponent(String(value ?? ""))));

const ESCAPE = "__escapeJson";
engine.registerHelper(ESCAPE, (value) => {
  if (value instanceof engine.SafeString) return value;
  if (value === null || value === undefined) return "";
  return JSON.stringify(String(value)).slice(1, -1);
});

/** Rewrites `{{value}}` to `{{__escapeJson value}}`. Triple braces stay raw. */
class EscapeValues extends Handlebars.Visitor {
  MustacheStatement(node: hbs.AST.MustacheStatement) {
    if (!node.escaped) return;
    const isCall = node.params.length > 0 || (node.hash?.pairs.length ?? 0) > 0;
    const value = isCall
      ? ({
          type: "SubExpression",
          path: node.path,
          params: node.params,
          hash: node.hash,
          loc: node.loc,
        } as hbs.AST.SubExpression)
      : (node.path as hbs.AST.Expression);
    node.path = {
      type: "PathExpression",
      data: false,
      depth: 0,
      parts: [ESCAPE],
      original: ESCAPE,
      loc: node.loc,
    } as hbs.AST.PathExpression;
    node.params = [value];
    node.hash = { type: "Hash", pairs: [], loc: node.loc } as hbs.AST.Hash;
  }
}

export function renderTemplate(template: string, context: object, mode: TemplateMode = "text"): string {
  try {
    const ast = engine.parse(template);
    if (mode === "json") new EscapeValues().accept(ast);
    return engine.compile(ast, { noEscape: true })(context);
  } catch (error) {
    // Trying again cannot fix a template.
    throw new NodeError(`Template error: ${(error as Error).message}`, { cause: error });
  }
}

/** Returns a short explanation when the template cannot be parsed. Used when saving. */
export function templateProblem(template: string): string | null {
  try {
    engine.parse(template);
    return null;
  } catch {
    const hint = template.includes("}}}") ? ' If a "}" follows a variable, put a space between them.' : "";
    return `Check the {{ }} in this template.${hint}`;
  }
}
