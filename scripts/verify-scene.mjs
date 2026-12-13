const blockedCalls = new Set([
  "createRoot",
  "hydrateRoot",
  "createPortal",
  "useState",
  "useReducer",
  "useSyncExternalStore",
  "querySelector",
  "querySelectorAll",
  "getElementsByClassName",
  "getElementsByTagName",
  "createTreeWalker",
  "createNodeIterator",
]);
const traversal = new Set([
  "children",
  "childNodes",
  "firstChild",
  "lastChild",
  "firstElementChild",
  "lastElementChild",
  "nextSibling",
  "previousSibling",
  "nextElementSibling",
  "previousElementSibling",
]);

function allowedTraversal(file, expression) {
  // Existing narrow exceptions for toolbar icons and owned multipart roots.
  return (
    (file === "src/rendering/scene/tool-cursor.ts" && expression === "node.children") ||
    (file === "src/rendering/scene/reconciliation/visibility-publication.ts" &&
      expression === "last.nextSibling")
  );
}

export function checkRenderingSyntax(file, node, source) {
  const scene = file.startsWith("src/rendering/scene/");
  if (!scene && !file.startsWith("src/rendering/motion/")) {
    return;
  }
  if (node.type === "ImportExpression") {
    throw new Error(`Dynamic import in ${file}`);
  }
  if (!scene) {
    return;
  }
  if (traversal.has(memberName(node))) {
    const expression = source.slice(node.start, node.end);
    if (!allowedTraversal(file, expression)) {
      throw new Error(`Scene DOM traversal in ${file}: ${expression}`);
    }
  }
  if (node.type === "CallExpression") {
    const name = callName(node.callee);
    if (blockedCalls.has(name)) {
      throw new Error(`Forbidden scene call in ${file}: ${name}`);
    }
  }
}

function memberName(node) {
  if (node.type !== "MemberExpression") {
    return undefined;
  }
  if (node.computed) {
    return literalName(node.property);
  }
  if (node.property.type === "Identifier") {
    return node.property.name;
  }
  return undefined;
}

function callName(node) {
  if (node.type === "Identifier") {
    return node.name;
  }
  return memberName(node);
}

function literalName(node) {
  if (node.type === "Literal") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
}
