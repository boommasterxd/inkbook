import { Visitor, visitorKeys } from "oxc-parser";
import { checkRenderingSyntax } from "./verify-scene.mjs";
import { dynamicDependency } from "./embedded-entries.mjs";
import { parseSource } from "./parse-source.mjs";

const NATIVE_APIS = new Set([
  "MessageChannel",
  "requestAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "postTask",
  "queueMicrotask",
  "setTimeout",
  "setInterval",
]);
const CLOCK_LIMIT_OPERATORS = new Set(["+", "-", "<", "<=", ">", ">="]);

// Only these boundary modules may initiate a native work handoff. Presentation
// frames and semantic timers use the scheduler's explicit ports elsewhere.
export const NATIVE_WORK_ADAPTERS = new Set([
  "src/obsidian/performance/window-work-scheduler.ts",
  "src/persistence/worker/runtime/worker-work-scheduler.ts",
]);

// A boundary file is not a blanket exemption. Each entry names the owning
// method and the number of native calls required by its injected host port.
const ADAPTER_NATIVE_SITES = new Map([
  ["src/obsidian/performance/window-work-scheduler.ts#openWindowTaskChannel#MessageChannel", 1],
  ["src/obsidian/performance/window-work-scheduler.ts#createWindowWorkScheduler#setTimeout", 1],
  [
    "src/obsidian/performance/window-work-scheduler.ts#createWindowWorkScheduler#requestAnimationFrame",
    1,
  ],
  [
    "src/persistence/worker/runtime/worker-work-scheduler.ts#createWorkerWorkScheduler#setTimeout",
    2,
  ],
  [
    "src/persistence/worker/runtime/worker-work-scheduler.ts#openWorkerTaskChannel#MessageChannel",
    1,
  ],
]);

// Semantic timers own gesture thresholds, animation exits, I/O deadlines, and
// event-turn cleanup. The exact method and call count prevent a new work loop
// from inheriting a whole-file exception.
const SEMANTIC_TIMER_SITES = new Map([
  ["src/obsidian/embeds/active-editor/clipboard-text-copy.ts#boundedWrite", 1],
  ["src/obsidian/dialogs/inkbook-motion-modal.ts##animate", 1],
  ["src/obsidian/embeds/active-editor/controller-actions.ts##confirmClipboardAction", 1],
  ["src/obsidian/embeds/active-editor/input/long-press.ts#schedule", 1],
  ["src/obsidian/embeds/active-editor/navigation/navigation-activity.ts#settle", 1],
  ["src/obsidian/embeds/active-editor/input/tool-cursor-controller.ts##schedulePenRelease", 1],
  ["src/obsidian/embeds/active-scene/active-scene-handoff.ts##startUnlockTransition", 1],
  ["src/obsidian/embeds/active-scene/active-scene-timeout.ts#wait", 1],
  ["src/obsidian/embeds/active-scene/canvas-touch-boundary.ts##handlePointerTerminal", 1],
  ["src/obsidian/runtime/embedded-module-loader.ts##startLoad", 1],
  ["src/obsidian/embeds/live-preview/host-zoom-measure-throttle.ts##armTimer", 1],
  ["src/obsidian/embeds/presentation/presentation-operation-feedback.ts##scheduleTimer", 1],
  ["src/obsidian/embeds/workspace/workspace-runtime-lifecycle.ts##armAutoActivationTimeout", 1],
  ["src/obsidian/embeds/workspace/workspace-runtime-workers.ts#createWorkspaceDocumentRuntimes", 1],
  ["src/obsidian/feedback/feedback-manager.ts##show", 2],
  ["src/obsidian/menus/adaptive-panel-height.ts#animate", 1],
  ["src/obsidian/menus/panels/adaptive-panel.ts#close", 1],
  ["src/obsidian/menus/panels/adaptive-panel.ts#onload", 1],
  ["src/obsidian/menus/owned-menu-factory.ts#close", 1],
  ["src/obsidian/menus/owned-menu-factory.ts#schedule", 1],
  ["src/obsidian/menus/panels/phone-sheet-swipe.ts##settle", 1],
  ["src/obsidian/menus/panels/phone-sheet-swipe.ts##suppressFollowingClick", 1],
  ["src/obsidian/settings/definitions/page-defaults.ts#animateBackgroundLayoutChange", 1],
  ["src/obsidian/settings/settings-panel-motion.ts##listenForCompletion", 1],
  ["src/persistence/saving/autosave/timer.ts#schedule", 1],
  ["src/persistence/worker/runtime/bridge/worker-host.ts#postHostedResult", 1],
  ["src/persistence/worker/runtime/bridge/request-timeout.ts#scheduleRequestTimeout", 1],
]);

// Refresh detection samples raw browser frames, outside the cooperative work queue.
const RAW_FRAME_SITES = new Map([["src/obsidian/performance/window-refresh-rate.ts##start", 1]]);

// Microtasks here settle host lifecycle or notification ordering. They do not
// resume incremental computation; that continuation belongs to WorkScheduler.
const HOST_MICROTASK_SITES = new Map([
  ["src/obsidian/embeds/active-editor/document-history.ts##armMarkdownMarkerSuppression", 1],
  ["src/obsidian/embeds/preview/document-recognition.ts#markLayoutReady", 1],
  ["src/obsidian/embeds/live-preview/live-preview.ts#subscribeRecognitions", 1],
  ["src/obsidian/menus/editor-toolbar-menu.ts##navigate", 1],
  ["src/obsidian/menus/editor-toolbar-menu.ts#afterMenuHandoff", 1],
]);

const SEMANTIC_NATIVE_SITES = new Map([
  ["setTimeout", SEMANTIC_TIMER_SITES],
  ["requestAnimationFrame", RAW_FRAME_SITES],
  ["queueMicrotask", HOST_MICROTASK_SITES],
]);

export function validateWorkScheduling(files, nativeAdapters = NATIVE_WORK_ADAPTERS) {
  const violations = [];
  for (const file of files) {
    const path = file.path.replaceAll("\\", "/");
    if (!/^src\/.*\.tsx?$/u.test(path)) {
      continue;
    }
    const { errors, program } = parseSource(path, file.content);
    if (errors.length > 0) {
      throw new Error(`${path}: ${errors[0].message}`);
    }
    checkSchedule(program, path, file.content, nativeAdapters.has(path), violations);
  }
  return violations;
}

function checkSchedule(program, path, content, adapter, violations) {
  const aliases = collectNativeAliases(program);
  const seen = new Map();
  const owners = [];
  let lineBreaks;

  function report(node, reason) {
    lineBreaks ??= [...content.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)].map(
      (match) => match.index + match[0].length,
    );
    const line = lineAt(lineBreaks, node.start);
    violations.push(`${path}:${line}: ${reason} scheduling must use the shared work scheduler.`);
  }
  function checkNativeCall(node) {
    const native = nativeCall(node, aliases);
    if (native !== undefined && !allowedNativeSite(path, owners.at(-1), native, seen, adapter)) {
      report(node, `native ${native}`);
    }
  }
  function checkBudget(node) {
    if (privateBudget(node)) {
      report(node, "local work deadline");
    }
  }
  function enterOwner(key, computed) {
    // Computed names include brackets in the declaration, so cannot match an approved site.
    owners.push(computed ? undefined : content.slice(key.start, key.end));
  }
  function exitOwner() {
    owners.pop();
  }
  function checkRendering(node) {
    checkRenderingSyntax(path, node, content);
  }

  new Visitor({
    AccessorProperty(node) {
      enterOwner(node.key, node.computed);
    },
    "AccessorProperty:exit": exitOwner,
    AssignmentExpression: checkBudget,
    CallExpression(node) {
      checkRendering(node);
      checkNativeCall(node);
    },
    DoWhileStatement: checkBudget,
    ForStatement: checkBudget,
    FunctionDeclaration(node) {
      if (node.id !== null) {
        enterOwner(node.id, false);
      }
    },
    "FunctionDeclaration:exit"(node) {
      if (node.id !== null) {
        exitOwner();
      }
    },
    ImportExpression(node) {
      checkRendering(node);
      // The dependency graph cannot resolve arbitrary computed import targets.
      dynamicDependency(path, node.source);
    },
    MemberExpression: checkRendering,
    MethodDefinition(node) {
      if (node.kind === "method") {
        enterOwner(node.key, node.computed);
      }
    },
    "MethodDefinition:exit"(node) {
      if (node.kind === "method") {
        exitOwner();
      }
    },
    NewExpression: checkNativeCall,
    Property(node) {
      if (node.method) {
        enterOwner(node.key, node.computed);
      }
    },
    "Property:exit"(node) {
      if (node.method) {
        exitOwner();
      }
    },
    PropertyDefinition(node) {
      enterOwner(node.key, node.computed);
    },
    "PropertyDefinition:exit": exitOwner,
    VariableDeclarator: checkBudget,
    WhileStatement: checkBudget,
  }).visit(program);
}

function lineAt(lineBreaks, offset) {
  let low = 0;
  let high = lineBreaks.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (lineBreaks[middle] <= offset) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low + 1;
}

function privateBudget(node) {
  if (node.type === "VariableDeclarator" && node.id.type === "Identifier") {
    return node.init !== null && hasClockBudget(node.id.name, node.init);
  }
  if (node.type === "AssignmentExpression" && node.operator === "=") {
    const left = unwrap(node.left);
    return hasClockBudget(left.type === "Identifier" ? left.name : dotName(left), node.right);
  }
  if (["WhileStatement", "DoWhileStatement", "ForStatement"].includes(node.type)) {
    return node.test !== null && containsNumericClockLimit(node.test);
  }
  return false;
}

function hasClockBudget(name, value) {
  return (
    (name !== undefined &&
      /(?:deadline|cutoff|sliceStarted|workEnd|budgetEnd|workUntil)$/iu.test(name) &&
      containsNowCall(value)) ||
    containsNumericClockLimit(value)
  );
}

function containsNumericClockLimit(node) {
  return (
    (node.type === "BinaryExpression" &&
      CLOCK_LIMIT_OPERATORS.has(node.operator) &&
      ((isNumericLiteral(unwrap(node.right)) && containsNowCall(node.left)) ||
        (isNumericLiteral(unwrap(node.left)) && containsNowCall(node.right)))) ||
    someChild(node, containsNumericClockLimit)
  );
}

function isNumericLiteral(node) {
  return node.type === "Literal" && typeof node.value === "number";
}

function containsNowCall(node) {
  if (node.type === "CallExpression") {
    const callee = unwrap(node.callee);
    if ((callee.type === "Identifier" && callee.name === "now") || dotName(callee) === "now") {
      return true;
    }
  }
  return someChild(node, containsNowCall);
}

function someChild(node, predicate) {
  for (const key of visitorKeys[node.type]) {
    const child = node[key];
    if (Array.isArray(child)) {
      if (child.some((entry) => entry !== null && predicate(entry))) {
        return true;
      }
    } else if (child != null && predicate(child)) {
      return true;
    }
  }
  return false;
}

function allowedNativeSite(path, owner, api, seen, adapter) {
  if (owner === undefined) {
    return false;
  }
  const sites = adapter ? ADAPTER_NATIVE_SITES : SEMANTIC_NATIVE_SITES.get(api);
  const site = `${path}#${owner}${adapter ? `#${api}` : ""}`;
  const limit = sites?.get(site);
  if (limit === undefined) {
    return false;
  }
  const count = (seen.get(site) ?? 0) + 1;
  seen.set(site, count);
  return count <= limit;
}

function collectNativeAliases(program) {
  const aliases = new Map();
  new Visitor({
    AssignmentExpression(node) {
      const target = unwrap(node.left);
      if (node.operator === "=" && target.type === "Identifier") {
        addNativeAlias(target.name, node.right, aliases);
      }
    },
    VariableDeclarator(node) {
      collectVariableAlias(node, aliases);
    },
  }).visit(program);
  return aliases;
}

function addNativeAlias(name, expression, aliases) {
  const api = nativeReference(expression, aliases);
  if (api !== undefined) {
    aliases.set(name, api);
  }
}

function collectVariableAlias({ id, init }, aliases) {
  if (init === null) {
    return;
  }
  if (id.type === "Identifier") {
    addNativeAlias(id.name, init, aliases);
    return;
  }
  if (id.type !== "ObjectPattern") {
    return;
  }
  for (const property of id.properties) {
    if (property.type !== "Property") {
      continue;
    }
    const binding =
      property.value.type === "AssignmentPattern" ? property.value.left : property.value;
    const api = property.computed ? undefined : propertyName(property.key);
    if (binding.type === "Identifier" && NATIVE_APIS.has(api)) {
      aliases.set(binding.name, api);
    }
  }
}

function nativeCall({ arguments: args, callee }, aliases) {
  for (const argument of args) {
    const forwarded = nativeReference(argument, aliases);
    if (forwarded !== undefined) {
      return forwarded;
    }
  }
  const expression = unwrap(callee);
  return dotName(expression) === "bind" ? undefined : nativeReference(expression, aliases);
}

function nativeReference(expression, aliases) {
  const value = unwrap(expression);
  if (value.type === "Identifier") {
    return NATIVE_APIS.has(value.name) ? value.name : aliases.get(value.name);
  }
  if (value.type === "MemberExpression") {
    const name = propertyName(value.property);
    if (!value.computed && ["bind", "call", "apply"].includes(name)) {
      return nativeReference(value.object, aliases);
    }
    return NATIVE_APIS.has(name) ? name : undefined;
  }
  if (value.type === "CallExpression" && dotName(value.callee) === "bind") {
    return nativeReference(value.callee.object, aliases);
  }
  return undefined;
}

function dotName(node) {
  if (node.type === "MemberExpression" && !node.computed) {
    return propertyName(node.property);
  }
  return undefined;
}

function propertyName(node) {
  if (node.type === "Identifier") {
    return node.name;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked ?? undefined;
  }
  return undefined;
}

function unwrap(expression) {
  let value = expression;
  while (value.type === "ParenthesizedExpression" || value.type === "ChainExpression") {
    value = value.expression;
  }
  return value;
}
