import { parseSync } from "oxc-parser";

function property(object, key) {
  if (
    object === null ||
    typeof object !== "object" ||
    typeof key !== "string" ||
    ["__proto__", "constructor", "prototype"].includes(key) ||
    !Object.hasOwn(object, key)
  ) {
    throw new Error("Unsupported workflow context property.");
  }
  return object[key];
}

function binary({ left: leftNode, right: rightNode, operator }, context, depth) {
  const left = evaluate(leftNode, context, depth + 1);
  const right = evaluate(rightNode, context, depth + 1);
  if (operator === "==" || operator === "!=") {
    if (!["string", "boolean"].includes(typeof left) || typeof left !== typeof right) {
      throw new Error("Workflow comparisons require matching string or boolean operands.");
    }
    return operator === "==" ? left === right : left !== right;
  }
  if (typeof left !== "boolean" || typeof right !== "boolean") {
    throw new Error("Workflow logical operands must be boolean.");
  }
  if (operator === "&&") {
    return left && right;
  }
  if (operator === "||") {
    return left || right;
  }
  throw new Error("Unsupported workflow condition operator.");
}

function evaluate(node, context, depth = 0) {
  if (depth > 32) {
    throw new Error("Workflow condition nesting exceeds the fixture limit.");
  }
  if (node.type === "Literal" && ["string", "boolean"].includes(typeof node.value)) {
    return node.value;
  }
  if (node.type === "Identifier") {
    return property(context, node.name);
  }
  if (node.type === "ParenthesizedExpression") {
    return evaluate(node.expression, context, depth + 1);
  }
  if (node.type === "ChainExpression") {
    return evaluate(node.expression, context, depth);
  }
  if (node.type === "BinaryExpression" || node.type === "LogicalExpression") {
    return binary(node, context, depth);
  }
  if (node.type === "MemberExpression") {
    const object = evaluate(node.object, context, depth + 1);
    const key = node.computed ? evaluate(node.property, context, depth + 1) : node.property.name;
    return property(object, key);
  }
  throw new Error("Unsupported workflow condition syntax.");
}

// This fixture interprets only the boolean/string subset used by the tested policies.
export function workflowCondition(expression, context) {
  if (typeof expression !== "string" || expression.length > 4096) {
    throw new Error("Invalid workflow condition size.");
  }
  const { program, errors } = parseSync("workflow-condition.js", expression, {
    preserveParens: true,
  });
  const [statement] = program.body;
  if (errors.length > 0 || program.body.length !== 1 || statement.type !== "ExpressionStatement") {
    throw new Error("Expected one workflow condition expression.");
  }
  const result = evaluate(statement.expression, context);
  if (typeof result !== "boolean") {
    throw new Error("Workflow condition must return a boolean.");
  }
  return result;
}
