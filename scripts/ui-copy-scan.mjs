#!/usr/bin/env node
import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const han = /\p{Script=Han}/u;
const dirs = ['apps', 'components', 'context', 'features', 'hooks', 'utils', 'test', 'tests', 'ios', 'native', 'presets', 'custom-apps', 'experiments', 'prototypes', 'worker'];
// 唯一例外進入掃描的記憶頁：只收 JSX 純呈現文字與原生元素的顯示屬性。
const displayOnlyPage = 'components/settings/LineConversationMemoryPage.tsx';
const activeDirs = new Set(dirs.slice(0, 6));
const extensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
const rootEntries = ['App.tsx', 'appEntry.tsx', 'index.tsx', 'constants.tsx', 'index.html'];
const generatedDir = /^(?:node_modules|\.git|dist|build|coverage|vendor|Pods)$/i;
const tests = /(?:^|\/)(?:__tests__|__mocks__|test|tests|fixtures|mocks|fake[-_]?llm)(?:\/|$)|\.(?:test|spec|fixture|mock)\.|(?:fakeLlm|demoData|sampleData)/i;
const memoryName = /mem(?:ory|ories)|monthlyRecall|archivist|digestReport|waterlineCalibrat|eventBox|roomPlates?|vector(?:store|search|memory|upgrade|embed)|[記记][憶忆]|神[經经][連连][結结接]|月度(?:精煉|精炼|總結|总结)|[線线][脈脉].{0,8}[歸归][檔档]/i;
const promptName = /prompt|(?:system|developer)(?:Instruction|Message|Text|Content)|提示(?:詞|词)/i;
const memoryModule = /(?:^|\/)(?:memoryPalace|lineConversationMemory|lineMemoryBridge|monthlyRecall|memoryDive[^/]*|linkedArchive[^/]*|storyTheater(?:Archive|VectorMemory)[^/]*|homeMemoryPostHook|memoryGuide|roomPlate[^/]*)(?:$|\/|\.)/i;
const userName = /^(?:userContent|userInput|userText|rawContent|originalContent|messageContent|systemPrompt|modelPrompt)$/i;
const attrs = new Set(['title', 'placeholder', 'alt', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription', 'label', 'description', 'helperText', 'emptyText', 'loadingText', 'errorText', 'tooltip', 'heading', 'subtitle', 'confirmText', 'cancelText', 'children']);
const confirmFields = new Set(['title', 'message', 'confirmText', 'cancelText']);
const confirmComponents = new Set(['ConfirmDialog', 'ConfirmDialogCard', 'BeautyConfirmDialog']);

function classifyFile(path) {
  const top = path.split('/')[0];
  if (tests.test(path) || top === 'presets') return 'test-fixture-or-seed';
  if (top === 'ios' || top === 'native') return 'native-or-memory';
  if (path === displayOnlyPage) return null;
  if (top === 'worker' && /\.bundle\.js$/.test(path)) return 'generated-bundle';
  if (memoryName.test(path) || /^(?:context\/OSContext\.tsx|utils\/(?:context|db)\.ts|components\/launcher\/widgetData\/archive\.ts|components\/date\/story\/StoryArchivePanel\.tsx)$/.test(path)) return 'native-or-memory';
  if (promptName.test(path)) return 'model-prompt';
  if (top === 'custom-apps') return 'user-content-or-third-party';
  if (!extensions.has(extname(path)) || (!activeDirs.has(top) && top !== 'worker' && !rootEntries.includes(path)) || /\.d\.[cm]?ts$/.test(path)) return 'outside-ast-scope';
  return null;
}

function discover(root) {
  const found = [];
  const walk = (base = '', allowed) => {
    for (const entry of readdirSync(join(root, base), { withFileTypes: true })) {
      if (allowed && !allowed.has(entry.name)) continue;
      const path = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !generatedDir.test(entry.name) && !entry.name.startsWith('.')) walk(path);
      if (entry.isFile() && (extensions.has(extname(path)) || /\.(swift|kt|java|html)$/i.test(path))) found.push(path);
    }
  };
  walk('', new Set([...dirs, ...rootEntries]));
  return found.sort();
}

function scanFile(ts, file, path, results, checker) {
  const { candidates, skippedNodes } = results;
  const claimed = new Set();
  const displayOnly = path === displayOnlyPage;
  const worker = path.startsWith('worker/');
  // 同檔中被拿來比對的字面值；追蹤出來的字串若撞名，視為混用。
  const compared = new Set();
  const identifiers = new Map();
  const named = node => node && (ts.isIdentifier(node) || ts.isStringLiteral(node)) ? node.text : '';
  const tag = node => ts.isJsxElement(node) ? named(node.openingElement.tagName) : node.tagName ? named(node.tagName) : '';
  const literal = node => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node) || ts.isJsxText(node);
  const location = node => {
    const start = ts.isJsxText(node) ? node.pos : node.getStart(file);
    const end = node.end;
    const { line, character } = file.getLineAndCharacterOfPosition(start);
    return { path, line: line + 1, column: character + 1, start, end };
  };
  const raw = node => node.getText(file);
  const member = node => ts.isPropertyAccessExpression(node) ? node.name.text : named(node);
  const declaration = node => {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  };
  const hookKind = expression => {
    if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression)) return null;
    const spec = declaration(expression.expression);
    if (!spec || !ts.isImportSpecifier(spec) || spec.isTypeOnly || spec.parent.parent.isTypeOnly) return null;
    const moduleName = named(spec.parent.parent.parent.moduleSpecifier);
    const importName = named(spec.propertyName ?? spec.name);
    if (importName === 'useOS' && /(?:^|\/)context\/OSContext(?:\.tsx?)?$/.test(moduleName)) return 'toast';
    if (importName === 'useConfirmDialog' && /(?:^|\/)hooks\/useConfirmDialog(?:\.tsx?)?$/.test(moduleName)) return 'confirm';
    return null;
  };
  const callKind = node => {
    const expr = node.expression;
    if (ts.isIdentifier(expr)) {
      const binding = declaration(expr);
      if (binding && ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent) && !binding.dotDotDotToken && !binding.initializer) {
        const variable = binding.parent.parent;
        if (ts.isVariableDeclaration(variable) && variable.initializer && (variable.parent.flags & ts.NodeFlags.Const)) {
          const key = named(binding.propertyName ?? binding.name);
          const hook = hookKind(variable.initializer);
          if (hook === 'toast' && key === 'addToast') return 'toast';
          if (hook === 'confirm' && key === 'requestConfirm') return 'confirm';
        }
      }
    }
    return null;
  };
  const attributeKind = node => {
    const name = raw(node.name);
    const element = tag(node.parent.parent);
    if (!attrs.has(name) && !(confirmComponents.has(element) && confirmFields.has(name))) return null;
    return { kind: `jsx:attr:${name}`, confidence: /^[a-z][a-z0-9]*$/.test(element) || confirmComponents.has(element) ? 'direct' : 'review' };
  };
  const skip = (node, reason) => {
    if (claimed.has(node)) return;
    claimed.add(node);
    if (han.test(file.text.slice(ts.isJsxText(node) ? node.pos : node.getStart(file), node.end)) || han.test(node.text ?? '')) skippedNodes.push({ ...location(node), reason });
  };
  const protectedReason = node => {
    for (let p = node; p && p !== file; p = p.parent) {
      // A declaration's name can label a protected scope. An arbitrary string
      // literal, e.g. a role marker used in a comparison, cannot name a scope.
      const name = named(p.name) || tag(p) || (ts.isCallExpression(p) ? member(p.expression) : '');
      // 記憶頁自己的元件名稱不代表其中的固定畫面文字是記憶資料。
      const pageScope = displayOnly && name === 'LineConversationMemoryPage' && (ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p));
      if (!pageScope && memoryName.test(name)) return 'native-or-memory';
      if (promptName.test(name)) return 'model-prompt';
      if (ts.isTemplateSpan(p)) return 'template-interpolation';
      if (ts.isCallExpression(p) && /^track(?:Event|Pageview)|^analytics$/i.test(name)) return 'analytics';
      if (ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken].includes(p.operatorToken.kind) || ts.isCaseClause(p) && p.expression === node) return 'comparison';
      if (userName.test(name) || ['script', 'style', 'textarea'].includes(name) || ts.isJsxAttribute(p) && /^(?:data-|key$|value$|defaultValue$|name$|id$)/.test(name)) return 'user-content-or-data';
      if (ts.isJsxElement(p) && tag(p) === 'option' && !p.openingElement.attributes.properties.some(a => ts.isJsxAttribute(a) && named(a.name) === 'value')) return 'implicit-option-value';
    }
    return null;
  };
  // The nearest JSX tree must actually be returned or nested in visible copy.
  // Do not assume JSX created as a data object, unknown prop or call argument is UI.
  const placed = start => {
    for (let child = start, p = start.parent; p; child = p, p = p.parent) {
      if (ts.isJsxAttribute(p)) {
        if (!attributeKind(p)) return false;
      } else if (ts.isPropertyAssignment(p)) {
        const call = p.parent.parent;
        return ts.isCallExpression(call) && call.arguments[0] === p.parent && callKind(call) === 'confirm' && confirmFields.has(named(p.name));
      } else if (ts.isFunctionLike(p)) {
        const parent = p.parent;
        if (ts.isCallExpression(parent)) {
          const callee = parent.expression;
          if (!(ts.isPropertyAccessExpression(callee) && ['map', 'flatMap'].includes(callee.name.text))) return false;
          // Ignore the known map/flatMap call but still require that its output is rendered.
          p = parent;
        } else {
          return ts.isFunctionDeclaration(p) || (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name));
        }
      } else if (ts.isConditionalExpression(p)) {
        if (p.condition === child) return false;
      } else if (ts.isBinaryExpression(p)) {
        const op = p.operatorToken.kind;
        if (![ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(op) || (op === ts.SyntaxKind.AmpersandAmpersandToken && p.left === child)) return false;
      } else if (!(ts.isJsxElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxOpeningElement(p) || ts.isJsxAttributes(p) || ts.isJsxFragment(p) || ts.isJsxExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isNonNullExpression(p) || ts.isReturnStatement(p) || ts.isBlock(p) || ts.isIfStatement(p) || ts.isSwitchStatement(p) || ts.isCaseBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p) || ts.isTryStatement(p) || ts.isCatchClause(p) || ts.isArrayLiteralExpression(p))) {
        return false;
      }
    }
    return false;
  };
  const partsFor = node => {
    if (!ts.isTemplateExpression(node)) return [{ text: node.text }];
    const parts = [{ text: node.head.text }];
    let from = node.head.end - 2;
    for (const span of node.templateSpans) {
      parts.push({ interpolation: file.text.slice(from, span.literal.getStart(file) + 1) }, { text: span.literal.text });
      from = span.literal.end - 2;
    }
    return parts;
  };
  // 最近的 JSX 容器是原生標籤：文字只進 DOM，不會以 props 傳給其他元件。
  const rendered = node => {
    for (let p = node.parent; p && p !== file; p = p.parent) {
      if (ts.isJsxAttribute(p)) return /^[a-z][a-z0-9]*$/.test(tag(p.parent.parent));
      if (ts.isJsxElement(p)) return /^[a-z][a-z0-9]*$/.test(tag(p));
    }
    return false;
  };
  // dom：字面值只會被畫出來，不會以資料離開本檔。callKind 已證明 toast／confirm 來自
  // useOS／useConfirmDialog，兩者只把訊息交給畫面渲染。
  const add = (node, kind, confidence, batch = confidence === 'direct', dom = /^(?:toast$|confirm:)/.test(kind) || (kind.startsWith('jsx:') && rendered(node))) => {
    if (claimed.has(node)) return;
    const parts = partsFor(node);
    if (!parts.some(p => p.text && han.test(p.text))) return;
    const reason = protectedReason(node) ?? (parts.some(p => memoryName.test(p.text ?? p.interpolation)) ? 'native-or-memory' : null)
      ?? (parts.some(p => /提示[詞词]/.test(p.text ?? '')) ? 'model-prompt' : null)
      ?? (kind.startsWith('jsx:') && !placed(node) ? 'non-display-or-unresolved' : null)
      ?? (displayOnly && !(kind.startsWith('jsx:') && confidence === 'direct') ? 'native-or-memory' : null)
      ?? (/^(?:alias|response):/.test(kind) && parts.some(p => compared.has(p.text)) ? 'mixed-use' : null);
    if (reason) return skip(node, reason);
    claimed.add(node);
    const loc = location(node);
    candidates.push({ ...loc, kind, confidence, batch, rendered: dom, source: file.text.slice(loc.start, loc.end), parts });
  };
  const eachLiteral = (node, visit) => {
    if (!node) return;
    if (literal(node)) visit(node);
    else if (ts.isConditionalExpression(node)) {
      eachLiteral(node.whenTrue, visit);
      eachLiteral(node.whenFalse, visit);
    } else if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
      eachLiteral(node.expression, visit);
    } else if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) eachLiteral(node.right, visit);
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        eachLiteral(node.left, visit);
        eachLiteral(node.right, visit);
      }
    }
  };
  const display = (node, kind, confidence, batch) => eachLiteral(node, n => add(n, kind, confidence, batch));

  // 非 JSX 追蹤：只跟同一檔案內、未匯出的 const，且每個用途都要能證明是畫面顯示。
  const symbolOf = id => ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : ts.isExportSpecifier(id.parent) ? checker.getExportSpecifierLocalTargetSymbol(id.parent) : checker.getSymbolAtLocation(id);
  const references = name => {
    const symbol = checker.getSymbolAtLocation(name);
    return (identifiers.get(name.text) ?? []).filter(id => id !== name && !ts.isTypeQueryNode(id.parent) && symbolOf(id) === symbol);
  };
  const displayUse = ref => {
    let child = ref;
    let p = ref.parent;
    for (; p; child = p, p = p.parent) {
      if (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p) || ts.isNonNullExpression(p)) continue;
      if (ts.isConditionalExpression(p)) {
        if (p.condition === child) return false;
      } else if (ts.isBinaryExpression(p)) {
        const op = p.operatorToken.kind;
        if (![ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(op)) return false;
        if (op === ts.SyntaxKind.AmpersandAmpersandToken && p.left === child) return false;
      } else break;
    }
    if (!p || !ts.isJsxExpression(p)) return false;
    const holder = p.parent;
    if (ts.isJsxAttribute(holder)) {
      if (attributeKind(holder)?.confidence !== 'direct') return false;
    } else if (ts.isJsxElement(holder)) {
      const element = tag(holder);
      if (['textarea', 'script', 'style'].includes(element)) return false;
      if (element === 'option' && !holder.openingElement.attributes.properties.some(a => ts.isJsxAttribute(a) && named(a.name) === 'value')) return false;
    } else if (!ts.isJsxFragment(holder)) return false;
    return !protectedReason(ref) && placed(ref);
  };
  // const 物件陣列：只在以 map／flatMap 逐項渲染時，按欄位判斷用途。
  const traceRows = (array, refs) => {
    const uses = new Map();
    let escaped = false;
    const record = (key, node) => {
      const use = uses.get(key) ?? { shown: false, other: false, dom: true };
      use[displayUse(node) ? 'shown' : 'other'] = true;
      use.dom &&= rendered(node);
      uses.set(key, use);
    };
    for (const ref of refs) {
      const access = ref.parent;
      if (!ts.isPropertyAccessExpression(access) || access.expression !== ref) { escaped = true; continue; }
      if (access.name.text === 'length') continue;
      const call = access.parent;
      const callback = ts.isCallExpression(call) && call.expression === access && ['map', 'flatMap'].includes(access.name.text) ? call.arguments[0] : null;
      if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length > 2) { escaped = true; continue; }
      const row = callback.parameters[0]?.name;
      if (!row) continue;
      if (ts.isIdentifier(row)) {
        for (const use of references(row)) {
          if (ts.isPropertyAccessExpression(use.parent) && use.parent.expression === use) record(use.parent.name.text, use.parent);
          else escaped = true;
        }
      } else if (ts.isObjectBindingPattern(row)) {
        for (const element of row.elements) {
          if (element.dotDotDotToken || !ts.isIdentifier(element.name)) { escaped = true; continue; }
          for (const use of references(element.name)) record(named(element.propertyName ?? element.name), use);
        }
      } else escaped = true;
    }
    for (const element of array.elements) {
      for (const property of element.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const use = uses.get(named(property.name));
        if (!use?.shown) continue;
        eachLiteral(property.initializer, n => escaped || use.other ? skip(n, protectedReason(n) ?? 'mixed-use') : add(n, 'alias:field', 'direct', true, use.dom));
      }
    }
  };
  const traceAlias = node => {
    const { name, initializer, parent } = node;
    if (!ts.isIdentifier(name) || !initializer || !(parent.flags & ts.NodeFlags.Const)) return;
    // 匯出值與非模組的頂層值可能被其他檔案使用，無法在單檔內確認。
    if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) return;
    if (ts.isSourceFile(parent.parent?.parent) && !ts.isExternalModule(file)) return;
    const refs = references(name);
    if (!refs.length) return;
    if (ts.isArrayLiteralExpression(initializer) && initializer.elements.every(e => ts.isObjectLiteralExpression(e))) return traceRows(initializer, refs);
    const shown = refs.filter(displayUse).length;
    if (!shown) return;
    eachLiteral(initializer, n => shown === refs.length ? add(n, 'alias:text', 'direct', true, refs.every(rendered)) : skip(n, protectedReason(n) ?? 'mixed-use'));
  };
  // Worker：只認通知 API，以及明確標示 text/plain 的回應本文。
  const property = (object, key) => object && ts.isObjectLiteralExpression(object)
    ? object.properties.find(p => ts.isPropertyAssignment(p) && named(p.name) === key)?.initializer : undefined;
  const plainText = init => {
    const headers = property(init, 'headers');
    if (!headers || !ts.isObjectLiteralExpression(headers)) return false;
    let type = null;
    for (const header of headers.properties) {
      if (ts.isSpreadAssignment(header)) type = null;
      else if (ts.isPropertyAssignment(header) && named(header.name).toLowerCase() === 'content-type') type = named(header.initializer);
    }
    return /^text\/plain\b/i.test(type ?? '');
  };
  // 圖片端點：同一函式的成功回應，其 Content-Type 變數已用純 image/* 白名單檢查。
  // 使用端是 <img> 或只看狀態碼與 MIME 的下載，錯誤本文不會顯示。
  const imageEndpoint = node => {
    let owner = node.parent;
    while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
    if (!owner?.body) return false;
    const checked = new Set();
    const served = new Set();
    ts.forEachChild(owner.body, function visit(n) {
      if (ts.isFunctionLike(n)) return;
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'includes') {
        const list = n.expression.expression;
        const value = n.arguments[0];
        if (ts.isArrayLiteralExpression(list) && list.elements.length && list.elements.every(e => ts.isStringLiteral(e) && e.text.startsWith('image/'))
          && value && ts.isIdentifier(value)) checked.add(declaration(value));
      }
      if (ts.isNewExpression(n) && named(n.expression) === 'Response') {
        const headers = property(n.arguments?.[1], 'headers');
        const type = headers && ts.isObjectLiteralExpression(headers)
          ? headers.properties.find(p => ts.isPropertyAssignment(p) && named(p.name).toLowerCase() === 'content-type')?.initializer : undefined;
        if (type && ts.isIdentifier(type)) served.add(declaration(type));
      }
      ts.forEachChild(n, visit);
    });
    return [...served].some(d => d && checked.has(d));
  };
  const workerUi = node => {
    if (ts.isCallExpression(node) && /(?:^|\.)registration\.showNotification$/.test(raw(node.expression))) {
      const [title, options] = node.arguments;
      display(title, 'notification:title', 'direct');
      display(property(options, 'body'), 'notification:body', 'direct');
    }
    // 回應本文可能被客戶端解析或比對：納入門檻偵測，但不得批次套用。
    if (ts.isNewExpression(node) && named(node.expression) === 'Response' && plainText(node.arguments?.[1])) {
      if (imageEndpoint(node)) eachLiteral(node.arguments[0], n => skip(n, 'image-endpoint-error'));
      else display(node.arguments[0], 'response:text', 'direct', false);
    }
  };

  ts.forEachChild(file, function index(node) {
    if (ts.isIdentifier(node)) {
      if (!identifiers.has(node.text)) identifiers.set(node.text, []);
      identifiers.get(node.text).push(node);
    }
    const comparedNodes = ts.isCaseClause(node) ? [node.expression]
      : ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind) ? [node.left, node.right] : [];
    for (const side of comparedNodes) if (ts.isStringLiteral(side) || ts.isNoSubstitutionTemplateLiteral(side)) compared.add(side.text);
    ts.forEachChild(node, index);
  });

  // Call and structural JSX handlers are deliberately positive allowlists.
  ts.forEachChild(file, function visit(node) {
    if (ts.isJsxText(node)) add(node, 'jsx:text', 'direct');
    if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) display(node, 'jsx:expression', 'direct');
    if (ts.isJsxAttribute(node)) {
      const attr = attributeKind(node);
      if (attr) display(node.initializer, attr.kind, attr.confidence);
    }
    if (ts.isCallExpression(node)) {
      const kind = callKind(node);
      const first = node.arguments[0];
      if (kind === 'toast') display(first, 'toast', 'direct');
      if (kind === 'confirm' && first && ts.isObjectLiteralExpression(first)) {
        for (const property of first.properties) {
          if (ts.isPropertyAssignment(property) && confirmFields.has(named(property.name))) display(property.initializer, `confirm:${named(property.name)}`, 'direct');
        }
      }
    }
    if (worker) workerUi(node);
    else if (!displayOnly && ts.isVariableDeclaration(node)) traceAlias(node);
    ts.forEachChild(node, visit);
  });
  ts.forEachChild(file, function record(node) {
    if (literal(node)) skip(node, protectedReason(node) ?? 'non-display-or-unresolved');
    ts.forEachChild(node, record);
  });
}

function convert(candidates) {
  const list = [...new Set(candidates.flatMap(c => c.parts.flatMap(p => p.text && han.test(p.text) ? [p.text] : [])))];
  const result = spawnSync(process.env.UI_COPY_PYTHON || 'python', [join(here, 'ui-copy-opencc.py')], {
    input: JSON.stringify(list), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60_000,
  });
  if (result.error || result.status !== 0) throw new Error(`OpenCC 批次轉換失敗：${result.error ?? result.stderr.trim()}`);
  const { texts, ...converter } = JSON.parse(result.stdout);
  if (texts.length !== list.length || texts.some(text => typeof text !== 'string')) throw new Error('OpenCC 回傳筆數或格式不符');
  const translated = new Map(list.map((text, i) => [text, texts[i]]));
  const taiwan = text => text.replaceAll('手賬', '手帳').replaceAll('賬號', '帳號');
  for (const candidate of candidates) {
    candidate.parts = candidate.parts.map(p => Object.hasOwn(p, 'text') ? { ...p, opencc: translated.get(p.text) ?? p.text, suggested: taiwan(translated.get(p.text) ?? p.text) } : p);
    candidate.original = candidate.parts.map(p => p.text ?? p.interpolation).join('');
    candidate.opencc = candidate.parts.map(p => p.opencc ?? p.interpolation).join('');
    candidate.suggested = candidate.parts.map(p => p.suggested ?? p.interpolation).join('');
    candidate.changed = candidate.original !== candidate.suggested;
  }
  return converter;
}

const keyFor = f => JSON.stringify([f.path, f.kind, f.rule, f.original]);

// Exact per-entry counts: repeated entries are repeated allowances.
function readBaseline(path) {
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  if (baseline.schemaVersion !== 1 || baseline.mode !== 'check' || baseline.baseline !== null || !Array.isArray(baseline.violations)) throw new Error('基準必須是未套用其他基準的 --check JSON 報告');
  const budget = new Map();
  for (const f of baseline.violations) {
    if (![f.path, f.kind, f.rule, f.original].every(s => typeof s === 'string' && s.length)) throw new Error('基準含無效的違規項目');
    const key = keyFor(f);
    budget.set(key, (budget.get(key) ?? 0) + 1);
  }
  return budget;
}

const entries = budget => [...budget].filter(([, count]) => count > 0).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  .map(([key, count]) => {
    const [path, kind, rule, original] = JSON.parse(key);
    return { path, kind, rule, original, count };
  });

// One line per occurrence, without line numbers or the local root, so that
// retiring existing copy shows up as deleted lines only.
function formatBaseline(findings) {
  const lines = findings.map(f => ({ path: f.path, kind: f.kind, rule: f.rule, original: f.original }))
    .map(f => [keyFor(f), JSON.stringify(f)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, line]) => line);
  return `{"schemaVersion":1,"mode":"check","baseline":null,"violations":[${lines.length ? `\n${lines.join(',\n')}\n` : ''}]}\n`;
}

function gate(candidates, baselinePath, previousPath) {
  const { rules } = JSON.parse(readFileSync(join(here, 'ui-copy-policy.json'), 'utf8'));
  const findings = [];
  for (const candidate of candidates) {
    if (candidate.confidence !== 'direct') continue;
    const { path, kind, line, column, parts } = candidate;
    // Match literal runs only; never match across or inside interpolation.
    const original = parts.map(p => p.text ?? p.interpolation).join('').replaceAll('\r\n', '\n');
    for (const rule of rules) {
      const terms = (rule.terms ?? []).filter(term => parts.some(p => p.text?.includes(term)));
      if (rule.characters) {
        const listed = new Set(rule.characters);
        terms.push(...new Set(parts.flatMap(p => [...(p.text ?? '')].filter(char => listed.has(char)))));
      }
      if (terms.length) findings.push({ path, kind, line, column, original, rule: rule.id, terms, preferred: rule.preferred });
    }
  }
  const budget = baselinePath ? readBaseline(baselinePath) : new Map();
  // A baseline may only shrink relative to what the trusted tree still contains.
  const grown = [];
  if (previousPath) {
    const previous = readBaseline(previousPath);
    grown.push(...entries(new Map([...budget].map(([key, count]) => [key, count - (previous.get(key) ?? 0)]))));
  }
  const matched = [];
  const violations = findings.filter(f => {
    const key = keyFor(f);
    const allowed = budget.get(key) ?? 0;
    if (!allowed) return true;
    budget.set(key, allowed - 1);
    matched.push(f);
    return false;
  });
  // Unused allowances must be removed, or retired copy could silently return.
  return { findings, matched, violations, stale: entries(budget), grown };
}

function main() {
  const { values } = parseArgs({ options: { root: { type: 'string' }, 'no-convert': { type: 'boolean' }, check: { type: 'boolean' },baseline: { type: 'string' }, previous: { type: 'string' }, 'emit-baseline': { type: 'boolean' } } });
  if (values.baseline && !values.check) throw new Error('--baseline 必須和 --check 一起使用');
  if (values.previous && (!values.baseline || values['emit-baseline'])) throw new Error('--previous 只能和 --check --baseline 一起使用');
  if (values['emit-baseline'] && !values.check) throw new Error('--emit-baseline 必須和 --check 一起使用');
  const root = realpathSync(values.root ?? join(here, '..'));
  if (!statSync(root).isDirectory()) throw new Error('掃描根目錄不是資料夾');
  const files = discover(root);
  const parseFiles = [];
  const scannedFiles = [];
  const skippedFiles = [];
  for (const path of files) {
    const reason = classifyFile(path);
    if (reason) skippedFiles.push({ path, reason });
    else parseFiles.push(path);
  }
  if (!parseFiles.length) throw new Error('找不到掃描範圍內的來源檔');
  const ts = require(process.env.UI_COPY_TYPESCRIPT ? resolve(process.env.UI_COPY_TYPESCRIPT) : 'typescript');
  const options = { allowJs: true, noResolve: true, noLib: true, jsx: ts.JsxEmit.Preserve };
  const host = ts.createCompilerHost(options, true);
  // The default TS reader strips the BOM, shifting every reported offset by 1.
  host.readFile = path => readFileSync(path, 'utf8');
  const program = ts.createProgram(parseFiles.map(path => join(root, path)), options, host);
  const results = { candidates: [], skippedNodes: [] };
  const checker = program.getTypeChecker();
  for (const path of parseFiles) {
    const file = program.getSourceFile(join(root, path));
    if (!file) throw new Error(`無法讀取來源：${path}`);
    // 記憶頁例外只在能解析時成立；否則維持整檔排除。
    if (path === displayOnlyPage && file.parseDiagnostics.length) {
      skippedFiles.push({ path, reason: 'native-or-memory' });
      continue;
    }
    if (file.parseDiagnostics.length) throw new Error(`無法解析來源：${path}：${ts.flattenDiagnosticMessageText(file.parseDiagnostics[0].messageText, ' ')}`);
    if (path !== displayOnlyPage && file.statements.some(n => (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && memoryModule.test(n.moduleSpecifier.text))) {
      skippedFiles.push({ path, reason: 'shared-with-native-memory' });
      continue;
    }
    scannedFiles.push(path);
    scanFile(ts, file, path, results, checker);
  }
  if (!scannedFiles.length) throw new Error('所有來源檔都已排除，掃描沒有涵蓋任何檔案');
  const compare = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.start - b.start;
  results.candidates.sort(compare);
  results.skippedNodes.sort(compare);
  skippedFiles.sort(compare);
  const header = { schemaVersion: 1, root, typescript: ts.version };
  if (values.check) {
    const { findings, matched, violations, stale, grown } = gate(results.candidates, values.baseline, values.previous);
    if (values['emit-baseline']) {
      // With --baseline, emit only what is both allowed and still present: it can never grow.
      process.stdout.write(formatBaseline(values.baseline ? matched : findings));
      if (values.baseline && violations.length) {
        process.stderr.write(`另有 ${violations.length} 筆不在原基準內，未寫入；請用不含 --emit-baseline 的 --check 查看。\n`);
        process.exitCode = 1;
      }
      return;
    }
    process.stdout.write(`${JSON.stringify({ ...header, mode: 'check', baseline: values.baseline ? resolve(values.baseline) : null, scannedFiles: scannedFiles.length, allowed: matched.length, violations, stale, grown }, null, 2)}\n`);
    process.exitCode = violations.length || stale.length || grown.length ? 1 : 0;
    return;
  }
  // --no-convert：只要範圍與候選位置（ui-copy-apply.mjs 用），不需要 Python/OpenCC。
  if (values['no-convert']) {
    process.stdout.write(`${JSON.stringify({ ...header, mode: 'dry-run', scannedFiles, ...results })}\n`);
    return;
  }
  const converter = convert(results.candidates);
  const tally = entries => entries.reduce((counts, entry) => (counts[entry.reason] = (counts[entry.reason] ?? 0) + 1, counts), {});
  const summary = {
    scannedFiles: scannedFiles.length, skippedFiles: tally(skippedFiles), skippedNodes: tally(results.skippedNodes),
    candidates: results.candidates.length, changed: results.candidates.filter(c => c.changed).length,
  };
  process.stdout.write(`${JSON.stringify({ ...header, mode: 'dry-run', converter, summary, scannedFiles, skippedFiles, ...results }, null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`UI 文案掃描失敗：${error.message}\n`);
  process.exitCode = 2;
}
