import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(process.argv[2] ?? '.');
const workspace = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const workspaceExclusions = ['*/dist/**', '*/coverage/**', 'docs/**'];
const files = ts.sys.readDirectory(
  root,
  ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'],
  [
    '**/node_modules/**',
    'dist/**',
    'coverage/**',
    ...(root === workspace ? workspaceExclusions : []),
    '**/.git/**',
    '**/.agents/**',
    '**/.codex/**',
    '**/.idea/**',
    '**/.vscode/**',
    '**/.env.*',
  ],
);
const program = ts.createProgram(files, {
  allowJs: true,
  noLib: true,
  noResolve: true,
  types: [],
});
const checker = program.getTypeChecker();
const segmenter = new Intl.Segmenter();
const printer = ts.createPrinter({ removeComments: true });
const modules = fileURLToPath(new URL('../src/modules/', import.meta.url));

function literalProperty(node) {
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) return node.text;
  if (ts.isComputedPropertyName(node)) {
    const key = ts.skipParentheses(node.expression);
    if (ts.isStringLiteralLike(key)) return key.text;
  }
}

function isMember(node) {
  return (
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
  );
}

for (const file of files) {
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Could not parse ${file}`);

  const isTypeScript = /\.[cm]?tsx?$/.test(file);
  const modulePath = relative(modules, file);
  const restrictEnv =
    !modulePath.split(sep).includes('..') &&
    file.endsWith('.ts') &&
    !/\.(spec|test)\.ts$/.test(file);
  const runtimeReads = new Set();
  const queryReads = new Set();
  const catchBindings = new Map();
  const writes = new Map();
  const letDeclarations = [];

  function report(position, severity, rule, message) {
    const { line, character } = source.getLineAndCharacterOfPosition(position);
    console.error(
      `${file}:${line + 1}:${character + 1} ${severity} ${rule}: ${message}`,
    );
    if (severity === 'error') process.exitCode = 1;
  }

  function error(node, rule, message) {
    report(node.getStart(source), 'error', rule, message);
  }

  function checkDirectiveComments() {
    // Ask the parser for comment trivia so strings and templates cannot be
    // mistaken for TypeScript directives.
    const comments = new Map();
    function collect(node) {
      for (const comment of [
        ...(ts.getLeadingCommentRanges(source.text, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(source.text, node.end) ?? []),
      ]) {
        comments.set(comment.pos, comment);
      }
      for (const child of node.getChildren(source)) collect(child);
    }
    collect(source);

    const firstStatement = source.statements[0];
    const firstLine = firstStatement
      ? source.getLineAndCharacterOfPosition(firstStatement.getStart(source))
          .line
      : Infinity;
    for (const { pos, end, kind } of comments.values()) {
      const text = source.text.slice(pos, end);
      if (
        kind === ts.SyntaxKind.SingleLineCommentTrivia &&
        /^\/\/\/?\s*@ts-nocheck/.test(text) &&
        source.getLineAndCharacterOfPosition(pos).line < firstLine
      ) {
        report(
          pos,
          'error',
          'ts-directive',
          'Do not disable TypeScript checking.',
        );
      }
      const lastLine =
        kind === ts.SyntaxKind.SingleLineCommentTrivia
          ? text.slice(2)
          : text
              .slice(2, -2)
              .split(/\r\n|[\n\r\u2028\u2029]/)
              .at(-1);
      if (/^[/*\s]*@ts-ignore/.test(lastLine)) {
        report(
          pos,
          'error',
          'ts-directive',
          'Use a documented @ts-expect-error instead of @ts-ignore.',
        );
      }
      const description = /^[/*\s]*@ts-expect-error(.*)/.exec(lastLine)?.[1];
      if (
        description !== undefined &&
        [...segmenter.segment(description.trim())].length < 3
      ) {
        report(
          pos,
          'error',
          'ts-directive',
          'Explain @ts-expect-error in at least three characters.',
        );
      }
    }
  }

  function checkRequire(node) {
    if (
      ts.isExternalModuleReference(node) ||
      (ts.isCallExpression(node) &&
        ts.isIdentifier(ts.skipParentheses(node.expression)) &&
        ts.skipParentheses(node.expression).text === 'require' &&
        !checker.getSymbolAtLocation(ts.skipParentheses(node.expression))
          ?.declarations?.length)
    ) {
      error(node, 'no-require-imports', 'Use an ECMAScript import.');
    }
  }

  function checkArguments(node) {
    if (node.text !== 'arguments' || !isTypeScript) return;
    if (checker.getSymbolAtLocation(node)?.declarations?.length) return;
    if (
      ts.isPropertyAccessExpression(node.parent) &&
      (node.parent.expression === node || node.parent.name === node)
    ) {
      return;
    }
    if (ts.isDeclarationName(node)) return;
    let owner = node.parent;
    while (owner && (!ts.isFunctionLike(owner) || ts.isArrowFunction(owner))) {
      owner = owner.parent;
    }
    if (owner) error(node, 'prefer-rest-params', 'Use rest parameters.');
  }

  function recordRead(node) {
    let symbol = checker.getSymbolAtLocation(node);
    if (
      ts.isShorthandPropertyAssignment(node.parent) &&
      node.parent.name === node
    ) {
      symbol = checker.getShorthandAssignmentValueSymbol(node.parent);
    }
    if (ts.isExportSpecifier(node.parent)) {
      symbol = checker.getExportSpecifierLocalTargetSymbol(node.parent);
      if (symbol) {
        const exportSpecifier = node.parent;
        const typeOnly =
          exportSpecifier.isTypeOnly ||
          exportSpecifier.parent.parent.isTypeOnly;
        (typeOnly ? queryReads : runtimeReads).add(symbol);
      }
      return;
    }
    if (!symbol) return;

    if (
      ts.isVariableDeclaration(node.parent) &&
      node.parent.name === node &&
      ts.isCatchClause(node.parent.parent) &&
      node.text.startsWith('_')
    ) {
      catchBindings.set(symbol, node);
      return;
    }
    if (ts.isDeclarationName(node)) return;
    if (ts.isWriteAccess(node)) {
      const references = writes.get(symbol) ?? [];
      references.push(node);
      writes.set(symbol, references);
      return;
    }
    let target = node;
    while (ts.isQualifiedName(target.parent) && target.parent.left === target) {
      target = target.parent;
    }
    if (ts.isTypeQueryNode(target.parent)) {
      queryReads.add(symbol);
    } else {
      runtimeReads.add(symbol);
    }
  }

  function checkConstGaps() {
    function bindings(name) {
      if (ts.isIdentifier(name)) return [name];
      return name.elements
        .filter(ts.isBindingElement)
        .flatMap((element) => bindings(element.name));
    }

    for (const declaration of letDeclarations) {
      const identifiers = bindings(declaration.name);
      const assigned = identifiers.map(
        (id) => writes.get(checker.getSymbolAtLocation(id)) ?? [],
      );
      if (declaration.initializer) {
        // Biome covers the whole pattern when every binding can become const.
        if (
          identifiers.length > 1 &&
          assigned.some((nodes) => nodes.length > 0)
        ) {
          for (const [index, id] of identifiers.entries()) {
            if (assigned[index].length === 0) {
              error(id, 'prefer-const', 'This binding is never reassigned.');
            }
          }
        }
        continue;
      }
      const [write] = assigned[0] ?? [];
      const assignment = write?.parent;
      if (
        assigned[0]?.length === 1 &&
        assignment &&
        ts.isBinaryExpression(assignment) &&
        assignment.left === write &&
        assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isExpressionStatement(assignment.parent) &&
        assignment.parent.parent === declaration.parent.parent.parent
      ) {
        error(write, 'prefer-const', 'Initialize this binding as a constant.');
      }
    }
  }

  function checkSpread(node) {
    if (
      !isTypeScript ||
      !ts.isCallExpression(node) ||
      node.arguments.length !== 2
    )
      return;
    const access = ts.skipParentheses(node.expression);
    if (!isMember(access)) return;
    const key = ts.isPropertyAccessExpression(access)
      ? access.name.text
      : ts.skipParentheses(access.argumentExpression);
    if (
      key !== 'apply' &&
      (typeof key === 'string' ||
        !ts.isStringLiteralLike(key) ||
        key.text !== 'apply')
    )
      return;
    const [receiver, list] = node.arguments.map(ts.skipParentheses);
    if (ts.isArrayLiteralExpression(list) || ts.isSpreadElement(list)) return;
    const applied = ts.skipParentheses(access.expression);
    const sameReceiver = isMember(applied)
      ? printer.printNode(
          ts.EmitHint.Expression,
          ts.skipParentheses(applied.expression),
          source,
        ) === printer.printNode(ts.EmitHint.Expression, receiver, source)
      : receiver.kind === ts.SyntaxKind.NullKeyword ||
        ts.isVoidExpression(receiver) ||
        (ts.isIdentifier(receiver) && receiver.text === 'undefined');
    if (sameReceiver) error(node, 'prefer-spread', 'Use the spread operator.');
  }

  function checkEnvDefaults(node) {
    if (!restrictEnv) return;
    // Biome handles ordinary destructuring but misses defaults in binding
    // patterns and nested assignment patterns.
    let initializer;
    let properties;
    if (
      (ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isObjectBindingPattern(node.name)
    ) {
      initializer = node.initializer;
      properties = node.name.elements.map(
        (element) => element.propertyName ?? element.name,
      );
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isObjectLiteralExpression(node.left) &&
      ts.isAssignmentTarget(node)
    ) {
      initializer = node.right;
      properties = node.left.properties.flatMap(({ name }) =>
        name ? [name] : [],
      );
    }
    if (!initializer || !properties) return;
    const value = ts.skipParentheses(initializer);
    if (!ts.isIdentifier(value) || value.text !== 'process') return;
    for (const property of properties) {
      if (literalProperty(property) === 'env') {
        error(
          property,
          'no-restricted-properties',
          'Inject configuration from config/env instead of reading process.env.',
        );
      }
    }
  }

  function visit(node) {
    checkRequire(node);
    checkSpread(node);
    checkEnvDefaults(node);
    if (
      ts.isVariableDeclaration(node) &&
      isTypeScript &&
      node.parent.flags & ts.NodeFlags.Let
    ) {
      letDeclarations.push(node);
    }
    if (
      ts.isTypeLiteralNode(node) &&
      node.members.length === 0 &&
      ts.isTypeParameterDeclaration(node.parent)
    ) {
      error(
        node,
        'no-empty-object-type',
        'Use an explicit non-nullish constraint.',
      );
    }
    if (
      ts.isInterfaceDeclaration(node) &&
      node.members.length === 0 &&
      node.heritageClauses?.[0]?.types.length === 1
    ) {
      error(node.name, 'no-empty-object-type', 'Alias the single supertype.');
    }
    if (ts.isIdentifier(node)) {
      checkArguments(node);
      recordRead(node);
    }
    ts.forEachChild(node, visit);
  }

  checkDirectiveComments();
  visit(source);
  checkConstGaps();
  for (const [symbol, node] of catchBindings) {
    if (!runtimeReads.has(symbol) && !queryReads.has(symbol)) {
      report(
        node.getStart(source),
        'warning',
        'unused-catch',
        'Unused catch binding.',
      );
    }
  }
  for (const symbol of queryReads) {
    if (runtimeReads.has(symbol) || symbol.name.startsWith('_')) continue;
    const binding = symbol.valueDeclaration;
    let declaration = binding;
    while (declaration && ts.isBindingElement(declaration)) {
      declaration = declaration.parent.parent;
    }
    if (!binding || !declaration || !ts.isVariableDeclaration(declaration))
      continue;
    const statement = declaration.parent.parent;
    if (
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      )
    ) {
      continue;
    }
    report(
      binding.name.getStart(source),
      'warning',
      'unused-runtime-binding',
      'This value is only used in a type query.',
    );
  }
}
