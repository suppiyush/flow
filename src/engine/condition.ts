import type { ConditionOperator } from "./node-config";

/** Compares two rendered strings. Numbers are compared as numbers only for greater/less than. */
export function evaluateCondition(left: string, operator: ConditionOperator, right: string): boolean {
  switch (operator) {
    case "equals":
      return left === right;
    case "not_equals":
      return left !== right;
    case "contains":
      return left.includes(right);
    case "is_empty":
      return left.trim() === "";
    case "is_not_empty":
      return left.trim() !== "";
    case "greater_than":
      return toNumber(left) > toNumber(right);
    case "less_than":
      return toNumber(left) < toNumber(right);
  }
}

function toNumber(value: string): number {
  const number = value.trim() === "" ? Number.NaN : Number(value);
  if (Number.isNaN(number)) throw new Error(`Condition: "${value.slice(0, 50)}" is not a number`);
  return number;
}
