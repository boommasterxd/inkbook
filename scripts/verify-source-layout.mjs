import { readFile, readdir } from "node:fs/promises";
import { Visitor } from "oxc-parser";
import { fileURLToPath } from "node:url";
import { parseSource } from "./parse-source.mjs";
import path from "node:path";
import { validateWorkScheduling } from "./verify-work-scheduling.mjs";

const SOURCE_FILE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:d\.ts|ts|tsx)$/;
const TEST_FILE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*\.test\.(?:mjs|ts|tsx)$/;
const TEST_APIS = new Set(["bench", "describe", "it", "suite", "test"]);
const TEST_MODULES = new Set(["node:test", "vitest"]);
const MAXIMUM_CSS_LINES = 500;
const FUNCTION_SCOPES = [
  "ArrowFunctionExpression",
  "FunctionExpression",
  "TSCallSignatureDeclaration",
  "TSConstructorType",
  "TSConstructSignatureDeclaration",
  "TSEmptyBodyFunctionExpression",
  "TSFunctionType",
  "TSIndexSignature",
  "TSMethodSignature",
];
const BLOCK_SCOPES = [
  "BlockStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "StaticBlock",
  "SwitchStatement",
];

export function validateSourceLayout(files) {
  const violations = [];
  for (const file of files) {
    const normalizedPath = file.path.split(path.sep).join("/");
    const name = path.posix.basename(normalizedPath);
    if (normalizedPath.startsWith("src/") && /\.tsx?$/u.test(name)) {
      if (!SOURCE_FILE_PATTERN.test(name)) {
        violations.push(`${normalizedPath}: TypeScript source files must use kebab-case.`);
      }
      if (normalizedPath.startsWith("src/rendering/scene/") && name.endsWith(".tsx")) {
        violations.push(`${normalizedPath}: the imperative scene must not contain TSX files.`);
      }
    }
    if (
      normalizedPath.startsWith("test/") &&
      !TEST_FILE_PATTERN.test(name) &&
      (/\.spec\.(?:mjs|ts|tsx)$/u.test(name) ||
        (!name.endsWith(".css") && containsExecutableTest(file.content, normalizedPath)))
    ) {
      violations.push(`${normalizedPath}: executable tests must use the *.test.* suffix.`);
    }
    if (normalizedPath.startsWith("src/") && name.endsWith(".css")) {
      const lines = physicalLineCount(file.content);
      if (lines > MAXIMUM_CSS_LINES) {
        violations.push(`${normalizedPath}: CSS files must not exceed 500 lines (found ${lines}).`);
      }
    }
  }
  violations.push(...validateWorkScheduling(files));
  return violations;
}

export async function verifyRepositoryLayout(rootDirectory) {
  const files = await collectFiles(rootDirectory, ["src", "test"]);
  return validateSourceLayout(files);
}

async function collectFiles(rootDirectory, directories) {
  const files = [];
  for (const directory of directories) {
    // oxlint-disable-next-line no-await-in-loop -- Append each source tree to the same ordered file inventory.
    await visitDirectory(path.join(rootDirectory, directory), rootDirectory, files);
  }
  return files;
}

async function visitDirectory(directory, rootDirectory, files) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      // oxlint-disable-next-line no-await-in-loop -- Traverse depth first to bound pending directory reads.
      await visitDirectory(absolutePath, rootDirectory, files);
    } else if (/\.(?:css|mjs|ts|tsx)$/u.test(entry.name)) {
      files.push({
        // oxlint-disable-next-line no-await-in-loop -- Limit the layout scan to one open source file at a time.
        content: await readFile(absolutePath, "utf8"),
        path: path.relative(rootDirectory, absolutePath),
      });
    }
  }
}

function physicalLineCount(content) {
  if (content.length === 0) {
    return 0;
  }
  const lineBreaks = content.match(/\n/gu)?.length ?? 0;
  return lineBreaks + (content.endsWith("\n") ? 0 : 1);
}

function containsExecutableTest(content, filePath) {
  const { errors, program } = parseSource(filePath, content, {
    lang: filePath.endsWith(".tsx") ? "tsx" : "ts",
  });
  if (errors.length > 0) {
    throw new Error(`${filePath}: ${errors[0].message}`);
  }
  const analysis = collectScopedCalls(program);
  return (
    analysis.hasTestModule &&
    analysis.calls.some(({ expression, scope }) => isTestCall(expression, scope))
  );
}

function collectScopedCalls(program) {
  let scope = createScope();
  const calls = [];
  let hasTestModule = false;

  function enterScope() {
    scope = createScope(scope);
  }
  function exitScope() {
    scope = scope.parent;
  }
  function enterFunction(node) {
    enterScope();
    addLocalBinding(node.id, scope);
    for (const parameter of node.params ?? node.parameters ?? []) {
      addLocalBinding(parameter, scope);
    }
  }
  function enterFunctionDeclaration(node) {
    addLocalBinding(node.id, scope);
    enterFunction(node);
  }

  const visitors = {
    CallExpression(node) {
      calls.push({ expression: node.callee, scope });
    },
    CatchClause(node) {
      enterScope();
      addLocalBinding(node.param, scope);
    },
    "CatchClause:exit": exitScope,
    ClassDeclaration(node) {
      addLocalBinding(node.id, scope);
      enterScope();
    },
    "ClassDeclaration:exit": exitScope,
    ClassExpression(node) {
      enterScope();
      addLocalBinding(node.id, scope);
    },
    "ClassExpression:exit": exitScope,
    FunctionDeclaration: enterFunctionDeclaration,
    "FunctionDeclaration:exit": exitScope,
    ImportDeclaration(node) {
      const importsTestModule = registerImportBindings(node, scope);
      hasTestModule ||= importsTestModule;
    },
    TSDeclareFunction: enterFunctionDeclaration,
    "TSDeclareFunction:exit": exitScope,
    VariableDeclarator(node) {
      addLocalBinding(node.id, scope);
    },
  };
  for (const type of FUNCTION_SCOPES) {
    visitors[type] = enterFunction;
    visitors[`${type}:exit`] = exitScope;
  }
  for (const type of BLOCK_SCOPES) {
    visitors[type] = enterScope;
    visitors[`${type}:exit`] = exitScope;
  }
  new Visitor(visitors).visit(program);
  return { calls, hasTestModule };
}

function createScope(parent) {
  return { bindings: new Map(), parent };
}

function registerImportBindings(node, scope) {
  const moduleName = node.source.value;
  const isTestModule = TEST_MODULES.has(moduleName);
  for (const specifier of node.specifiers) {
    const binding = isTestModule ? testImportBinding(specifier, moduleName) : "local";
    scope.bindings.set(specifier.local.name, binding);
  }
  return isTestModule;
}

function testImportBinding(specifier, moduleName) {
  if (specifier.type === "ImportSpecifier") {
    const name = specifier.imported.name ?? specifier.imported.value;
    return TEST_APIS.has(name) ? "direct-test" : "local";
  }
  if (specifier.type === "ImportDefaultSpecifier" && moduleName === "node:test") {
    return "direct-test";
  }
  return "namespace-test";
}

function addLocalBinding(pattern, scope) {
  switch (pattern?.type) {
    case "Identifier":
      scope.bindings.set(pattern.name, "local");
      break;
    case "ArrayPattern":
      for (const element of pattern.elements) {
        addLocalBinding(element, scope);
      }
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        addLocalBinding(
          property.type === "RestElement" ? property.argument : property.value,
          scope,
        );
      }
      break;
    case "AssignmentPattern":
      addLocalBinding(pattern.left, scope);
      break;
    case "RestElement":
      addLocalBinding(pattern.argument, scope);
      break;
    case "TSParameterProperty":
      addLocalBinding(pattern.parameter, scope);
      break;
  }
}

function isTestCall(expression, scope) {
  const names = expressionNames(expression);
  const [root] = names;
  if (root === undefined) {
    return false;
  }
  const binding = resolveBinding(scope, root);
  if (binding === "direct-test") {
    return true;
  }
  if (binding === "namespace-test") {
    return names.some((name) => TEST_APIS.has(name));
  }
  return binding === undefined && TEST_APIS.has(root);
}

function resolveBinding(scope, name) {
  for (let current = scope; current !== undefined; current = current.parent) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) {
      return binding;
    }
  }
  return undefined;
}

function expressionNames(expression) {
  if (expression.type === "Identifier") {
    return [expression.name];
  }
  if (expression.type === "MemberExpression") {
    const property = memberName(expression);
    const receiver = expressionNames(expression.object);
    return receiver.length && property !== undefined ? [...receiver, property] : [];
  }
  if (expression.type === "CallExpression") {
    return expressionNames(expression.callee);
  }
  if (expression.type === "ChainExpression") {
    return expressionNames(expression.expression);
  }
  if (expression.type === "TaggedTemplateExpression") {
    return expressionNames(expression.tag);
  }
  return [];
}

function memberName({ computed, property }) {
  if (!computed) {
    return property.type === "PrivateIdentifier" ? `#${property.name}` : property.name;
  }
  if (property.type === "Literal" && typeof property.value === "string") {
    return property.value;
  }
  if (property.type === "TemplateLiteral" && property.expressions.length === 0) {
    return property.quasis[0].value.cooked ?? undefined;
  }
  return undefined;
}

const invokedPath = process.argv[1] === undefined ? undefined : path.resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) {
  const rootDirectory = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const violations = await verifyRepositoryLayout(rootDirectory);
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  }
}
