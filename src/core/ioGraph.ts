/**
 * Finds network I/O in a single file, and which named functions do I/O (directly or
 * transitively through other functions in the same file).
 *
 * Network I/O is a call to:
 *   - fetch(...)                          (also globalThis.fetch / window.fetch / self.fetch)
 *   - axios(...), axios.get|post|...(...)  (also on a variable assigned from axios.create(...))
 *   - got(...),   got.get|post|...(...)    (also on a variable assigned from got.extend(...))
 *
 * "axios" / "got" means the literal identifier, or any local name bound to the module by
 * `import x from 'axios'`, `import * as x from 'axios'` or `const x = require('axios')`.
 *
 * Instances can live in a variable or on a class field (`private http = axios.create()`, or
 * `this.http = axios.create()` in the constructor), used as `this.http.get(...)`.
 *
 * Class methods are tracked as "Class.method". Calls are followed for `this.method()` inside the
 * class, `obj.method()` where `const obj = new Class()`, and static `Class.method()`.
 *
 * Deliberately missed (keeps the heuristic simple and predictable):
 *   - other HTTP clients (AWS SDK, node:http, undici, superagent, NestJS HttpService, ...)
 *   - instances passed in as parameters or injected (`constructor(private http: AxiosInstance)`)
 *   - cross-file calls: an imported helper or client class that does I/O is invisible
 *   - methods on object literals, and inheritance (`super.get()`, methods from a base class)
 */
import * as ts from 'typescript';
import { dottedName, hasExportModifier, hasProperty, strip, walk, type FunctionNode, type Tri } from './ast';

export type HttpClient = 'fetch' | 'axios' | 'got';

export interface IoCall {
  call: ts.CallExpression;
  client: HttpClient;
  /** 'call' for axios(...)/got(...)/fetch(...) themselves, otherwise the method name, e.g. 'get'. */
  method: string;
  /** Name of the axios.create()/got.extend() instance the call was made on, if any. */
  instance?: string;
  /** The argument carrying request options (axios config / fetch init / got options), if passed. */
  options?: ts.Expression;
}

export interface ClientInstance {
  name: string;
  client: 'axios' | 'got';
  declaration: ts.Node;
  /** Options object passed to create()/extend(), if any. */
  options?: ts.Expression;
  /** Whether the instance sets `timeout` (in create() options or via `x.defaults.timeout = ...`). */
  timeout: Tri;
  /** Whether the instance sets `validateStatus` (axios only). */
  validateStatus: Tri;
}

export interface FunctionInfo {
  name: string;
  node: FunctionNode;
  /** The statement/declaration that introduces the name (for signature ranges). */
  declaration: ts.Node;
  exported: boolean;
  /** Body contains a network I/O call (not counting nested named functions). */
  directIo: boolean;
  /** Names this function calls, or passes as a callback argument (e.g. `items.map(fetchOne)`). */
  calls: Set<string>;
  /** Direct I/O, or calls (transitively) an I/O function in this file. */
  isIo: boolean;
}

const AXIOS_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'request', 'head', 'options']);
const GOT_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head']);
/** Methods whose request config is the 3rd argument: axios.post(url, data, config). */
const AXIOS_DATA_METHODS = new Set(['post', 'put', 'patch']);

export class IoGraph {
  readonly axiosNames = new Set<string>(['axios']);
  readonly gotNames = new Set<string>(['got']);
  readonly instances = new Map<string, ClientInstance>();
  /** True when the file sets `axios.defaults.timeout = ...` (applies to all axios calls). */
  globalAxiosTimeout = false;

  readonly functions: FunctionInfo[] = [];
  readonly functionsByNode = new Map<ts.Node, FunctionInfo>();
  readonly ioFunctionNames = new Set<string>();
  /** Class declarations in the file, by name. */
  readonly classNames = new Set<string>();
  /** All `const/let/var x = <init>` declarations by name, for resolving identifiers. */
  readonly variables = new Map<string, ts.VariableDeclaration[]>();
  /** Every network I/O call in the file. */
  readonly ioCalls: IoCall[] = [];

  private readonly ioCallByNode = new Map<ts.CallExpression, IoCall>();

  constructor(readonly sourceFile: ts.SourceFile) {
    this.collectBindings();
    this.collectInstances();
    this.collectIoCalls();
    this.collectFunctions();
    this.propagateIo();
  }

  /** The network I/O call this is, if it is one. */
  ioCall(call: ts.CallExpression): IoCall | undefined {
    return this.ioCallByNode.get(call);
  }

  /** Is this a call to (or a callback reference to) a same-file I/O function? */
  isIoFunctionCall(call: ts.CallExpression): boolean {
    const name = this.calledName(call);
    return name !== undefined && this.ioFunctionNames.has(name);
  }

  /**
   * The tracked-function name a call refers to: `foo()` → "foo", `this.reserve()` inside class
   * Inventory → "Inventory.reserve", `inventory.reserve()` with `const inventory = new Inventory()`
   * → "Inventory.reserve", `Inventory.create()` → "Inventory.create". Undefined otherwise.
   */
  calledName(call: ts.CallExpression): string | undefined {
    const callee = strip(call.expression);
    if (ts.isIdentifier(callee)) return callee.text;
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const method = callee.name.text;
    const recv = strip(callee.expression);
    if (recv.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = enclosingClassName(call);
      return cls ? `${cls}.${method}` : undefined;
    }
    if (ts.isIdentifier(recv)) {
      if (this.classNames.has(recv.text)) return `${recv.text}.${method}`;
      const decls = this.variables.get(recv.text) ?? [];
      const init = decls.length === 1 && decls[0]!.initializer ? strip(decls[0]!.initializer) : undefined;
      if (init && ts.isNewExpression(init) && ts.isIdentifier(init.expression) && this.classNames.has(init.expression.text)) {
        return `${init.expression.text}.${method}`;
      }
    }
    return undefined;
  }

  /** Network I/O, or a call to an I/O function. */
  isIoish(call: ts.CallExpression): boolean {
    return this.ioCallByNode.has(call) || this.isIoFunctionCall(call);
  }

  /** Does the subtree do network I/O directly, call an I/O function, or pass one as a callback? */
  containsIo(node: ts.Node): boolean {
    let found = false;
    walk(node, (n) => {
      if (found) return false;
      if (ts.isIdentifier(n) && this.ioFunctionNames.has(n.text) && isCalledOrPassed(n)) found = true;
      else if (ts.isCallExpression(n) && this.isIoish(n)) found = true;
      return !found;
    });
    return found;
  }

  /** Calls in the subtree that are network I/O or calls to I/O functions. */
  ioishCalls(node: ts.Node): ts.CallExpression[] {
    const out: ts.CallExpression[] = [];
    walk(node, (n) => {
      if (ts.isCallExpression(n) && this.isIoish(n)) out.push(n);
    });
    return out;
  }

  functionsNamed(name: string): FunctionInfo[] {
    return this.functions.filter((f) => f.name === name);
  }

  /** The innermost tracked (named) function containing `node`. */
  namedFunctionOf(node: ts.Node): FunctionInfo | undefined {
    for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
      const info = this.functionsByNode.get(p);
      if (info) return info;
    }
    return undefined;
  }

  /** Every name reachable from `roots` by following calls (including the roots). */
  reachableFrom(roots: Iterable<string>): Set<string> {
    const seen = new Set<string>();
    const queue = [...roots];
    while (queue.length > 0) {
      const name = queue.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      for (const f of this.functionsNamed(name)) queue.push(...f.calls);
    }
    return seen;
  }

  /** Resolves `x` to `{...}` when x is a same-file variable initialised with an object literal. */
  resolveObject(e: ts.Expression | undefined): ts.ObjectLiteralExpression | undefined {
    if (!e) return undefined;
    const s = strip(e);
    if (ts.isObjectLiteralExpression(s)) return s;
    if (ts.isIdentifier(s)) {
      const decls = this.variables.get(s.text) ?? [];
      // Only trust an unambiguous name: two declarations could be different scopes.
      if (decls.length === 1 && decls[0]!.initializer) {
        const init = strip(decls[0]!.initializer);
        if (ts.isObjectLiteralExpression(init)) return init;
      }
    }
    return undefined;
  }

  /** Does an options expression define `prop`? 'unknown' if we can't see inside it. */
  optionHas(options: ts.Expression | undefined, prop: string): Tri {
    if (!options) return 'no';
    const obj = this.resolveObject(options);
    return obj ? hasProperty(obj, prop) : 'unknown';
  }

  // ---------------------------------------------------------------------------------------

  private collectBindings(): void {
    walk(this.sourceFile, (n) => {
      // import axios from 'axios' / import * as ax from 'axios' / import { default as ax } from 'axios'
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        const target = this.moduleSet(n.moduleSpecifier.text);
        const clause = n.importClause;
        if (target && clause) {
          if (clause.name) target.add(clause.name.text);
          const nb = clause.namedBindings;
          if (nb && ts.isNamespaceImport(nb)) target.add(nb.name.text);
          if (nb && ts.isNamedImports(nb)) {
            for (const el of nb.elements) {
              if ((el.propertyName?.text ?? el.name.text) === 'default') target.add(el.name.text);
            }
          }
        }
      }
      if (ts.isClassDeclaration(n) && n.name) this.classNames.add(n.name.text);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
        const list = this.variables.get(n.name.text) ?? [];
        list.push(n);
        this.variables.set(n.name.text, list);
        // const ax = require('axios') / require('axios').default
        if (n.initializer) {
          const mod = requiredModule(n.initializer);
          const target = mod ? this.moduleSet(mod) : undefined;
          if (target) target.add(n.name.text);
        }
      }
    });
  }

  private moduleSet(specifier: string): Set<string> | undefined {
    if (specifier === 'axios') return this.axiosNames;
    if (specifier === 'got') return this.gotNames;
    return undefined;
  }

  private collectInstances(): void {
    walk(this.sourceFile, (n) => {
      // const api = axios.create({...}) / const client = got.extend({...})
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        this.registerInstance(n.name.text, n.initializer, n);
      }
      // class X { private http = axios.create({...}) }  →  this.http
      if (ts.isPropertyDeclaration(n) && n.initializer && (ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name))) {
        this.registerInstance(`this.${n.name.text}`, n.initializer, n);
      }
      // this.http = axios.create({...})  (usually in a constructor)
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = strip(n.left);
        if (ts.isPropertyAccessExpression(left) && strip(left.expression).kind === ts.SyntaxKind.ThisKeyword) {
          this.registerInstance(`this.${left.name.text}`, n.right, n);
        }
      }
    });
    // axios.defaults.timeout = 5000 / api.defaults.timeout = 5000
    walk(this.sourceFile, (n) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = strip(n.left);
        if (ts.isPropertyAccessExpression(left) && left.name.text === 'timeout') {
          const defaults = strip(left.expression);
          if (ts.isPropertyAccessExpression(defaults) && defaults.name.text === 'defaults') {
            const target = dottedName(defaults.expression);
            if (target) {
              if (this.axiosNames.has(target)) this.globalAxiosTimeout = true;
              const inst = this.instances.get(target);
              if (inst) inst.timeout = 'yes';
            }
          }
        }
      }
    });
  }

  /** Records `name` as an axios/got instance if `init` is axios.create(...) / got.extend(...). */
  private registerInstance(name: string, initializer: ts.Expression, declaration: ts.Node): void {
    const init = strip(initializer);
    if (!ts.isCallExpression(init) || !ts.isPropertyAccessExpression(init.expression)) return;
    const obj = strip(init.expression.expression);
    const method = init.expression.name.text;
    if (!ts.isIdentifier(obj)) return;
    const client =
      this.axiosNames.has(obj.text) && method === 'create' ? 'axios' : this.gotNames.has(obj.text) && method === 'extend' ? 'got' : undefined;
    if (!client) return;
    const options = init.arguments[0];
    this.instances.set(name, {
      name,
      client,
      declaration,
      options,
      timeout: this.optionHas(options, 'timeout'),
      validateStatus: this.optionHas(options, 'validateStatus'),
    });
  }

  private collectIoCalls(): void {
    walk(this.sourceFile, (n) => {
      if (ts.isCallExpression(n)) {
        const io = this.classify(n);
        if (io) {
          this.ioCalls.push(io);
          this.ioCallByNode.set(n, io);
        }
      }
    });
  }

  private classify(call: ts.CallExpression): IoCall | undefined {
    const callee = strip(call.expression);
    const args = call.arguments;

    if (ts.isIdentifier(callee)) {
      const name = callee.text;
      if (name === 'fetch') return { call, client: 'fetch', method: 'call', options: args[1] };
      // axios(config) or axios(url, config); same shape for instances.
      const inst = this.instances.get(name);
      // A lone string argument is a URL, not a config object.
      const single = args.length >= 2 ? args[1] : args[0] && !isStringish(args[0]) ? args[0] : undefined;
      if (this.axiosNames.has(name) || inst?.client === 'axios') {
        return { call, client: 'axios', method: 'call', instance: inst?.name, options: single };
      }
      // got(url, options) or got(options). got's first argument is almost always the URL, so a
      // lone argument only counts as options when we can see it is an object.
      if (this.gotNames.has(name) || inst?.client === 'got') {
        const options = args.length >= 2 ? args[1] : this.resolveObject(args[0]) ? args[0] : undefined;
        return { call, client: 'got', method: 'call', instance: inst?.name, options };
      }
      return undefined;
    }

    if (ts.isPropertyAccessExpression(callee)) {
      // this.http(...): an instance on a class field, called directly.
      const whole = dottedName(callee);
      const direct = whole ? this.instances.get(whole) : undefined;
      if (direct) {
        const single = args.length >= 2 ? args[1] : args[0] && !isStringish(args[0]) ? args[0] : undefined;
        return { call, client: direct.client, method: 'call', instance: direct.name, options: single };
      }
      const method = callee.name.text;
      const name = dottedName(callee.expression);
      if (!name) return undefined;
      if (method === 'fetch' && (name === 'globalThis' || name === 'window' || name === 'self')) {
        return { call, client: 'fetch', method: 'call', options: args[1] };
      }
      const inst = this.instances.get(name);
      if ((this.axiosNames.has(name) || inst?.client === 'axios') && AXIOS_METHODS.has(method)) {
        const index = method === 'request' ? 0 : AXIOS_DATA_METHODS.has(method) ? 2 : 1;
        return { call, client: 'axios', method, instance: inst?.name, options: args[index] };
      }
      if ((this.gotNames.has(name) || inst?.client === 'got') && GOT_METHODS.has(method)) {
        return { call, client: 'got', method, instance: inst?.name, options: args[1] };
      }
    }
    return undefined;
  }

  /**
   * Tracks named functions in three forms (plus their exported variants):
   *   function foo() {}            const foo = async () => {}            const foo = async function () {}
   * plus `export default (...) => {}` (named "default"), CommonJS `exports.foo = () => {}`,
   * and class methods / arrow-function fields (named "Class.method").
   */
  private collectFunctions(): void {
    const exportedNames = new Set<string>();

    walk(this.sourceFile, (n) => {
      if (ts.isFunctionDeclaration(n) && n.name && n.body) {
        this.track(n.name.text, n, n, hasExportModifier(n));
      } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        const init = strip(n.initializer);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
          const statement = n.parent?.parent;
          const exported = statement !== undefined && ts.isVariableStatement(statement) && hasExportModifier(statement);
          this.track(n.name.text, init, statement && ts.isVariableStatement(statement) ? statement : n, exported);
        }
      } else if ((ts.isMethodDeclaration(n) || ts.isPropertyDeclaration(n)) && n.parent && ts.isClassLike(n.parent) && n.parent.name) {
        const member = ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name) ? n.name.text : undefined;
        const fnNode = ts.isMethodDeclaration(n) ? (n.body ? n : undefined) : n.initializer && strip(n.initializer);
        if (member && fnNode && (ts.isMethodDeclaration(fnNode) || ts.isArrowFunction(fnNode) || ts.isFunctionExpression(fnNode))) {
          this.track(`${n.parent.name.text}.${member}`, fnNode, n, false);
        }
      } else if (ts.isExportAssignment(n)) {
        // export default <expr>
        const e = strip(n.expression);
        if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) this.track('default', e, n, true);
        else if (ts.isIdentifier(e)) exportedNames.add(e.text);
      } else if (ts.isExportDeclaration(n) && !n.moduleSpecifier && n.exportClause && ts.isNamedExports(n.exportClause)) {
        // export { handler } / export { handler as main }
        for (const el of n.exportClause.elements) exportedNames.add((el.propertyName ?? el.name).text);
      } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        // exports.handler = ... / module.exports.handler = ...
        const name = commonJsExportName(n.left);
        if (name) {
          const right = strip(n.right);
          if (ts.isArrowFunction(right) || ts.isFunctionExpression(right)) this.track(name, right, n, true);
          else if (ts.isIdentifier(right)) exportedNames.add(right.text);
        }
      }
    });

    for (const f of this.functions) {
      if (exportedNames.has(f.name)) f.exported = true;
      this.scanBody(f);
    }
  }

  private track(name: string, node: FunctionNode, declaration: ts.Node, exported: boolean): void {
    const info: FunctionInfo = { name, node, declaration, exported, directIo: false, calls: new Set(), isIo: false };
    this.functions.push(info);
    this.functionsByNode.set(node, info);
  }

  /**
   * Records direct I/O and called names. Anonymous callbacks inside the body count as part of
   * the function; nested *named* functions don't (they're tracked on their own and only count
   * if this function actually calls them).
   */
  private scanBody(f: FunctionInfo): void {
    const body = f.node.body;
    if (!body) return;
    walk(body, (n) => {
      if (n !== body && this.functionsByNode.has(n)) return false;
      if (ts.isCallExpression(n)) {
        if (this.ioCallByNode.has(n)) f.directIo = true;
        const name = this.calledName(n);
        if (name) f.calls.add(name);
        // A function passed as a callback is (almost always) called: items.map(fetchOne).
        for (const arg of n.arguments) {
          const a = strip(arg);
          if (ts.isIdentifier(a)) f.calls.add(a.text);
        }
      }
      return undefined;
    });
  }

  /**
   * Fixed point: a function is I/O if it does I/O directly or calls an I/O function.
   * Functions are matched by name only, so if two functions share a name and either does
   * I/O, calls to that name count as I/O (the safe direction for a scaling linter).
   */
  private propagateIo(): void {
    for (const f of this.functions) {
      f.isIo = f.directIo;
      if (f.isIo) this.ioFunctionNames.add(f.name);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of this.functions) {
        if (f.isIo) continue;
        for (const name of f.calls) {
          if (this.ioFunctionNames.has(name)) {
            f.isIo = true;
            this.ioFunctionNames.add(f.name);
            changed = true;
            break;
          }
        }
      }
    }
    // Every function sharing an I/O name is treated as I/O (see doc comment above).
    for (const f of this.functions) {
      if (this.ioFunctionNames.has(f.name)) f.isIo = true;
    }
  }
}

export function buildIoGraph(sourceFile: ts.SourceFile): IoGraph {
  return new IoGraph(sourceFile);
}

/** `foo(...)` or `x.map(foo)`: the identifier is called or handed to something that calls it. */
function isCalledOrPassed(id: ts.Identifier): boolean {
  let child: ts.Node = id;
  let parent = id.parent;
  while (parent && (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent))) {
    child = parent;
    parent = parent.parent;
  }
  if (!parent || !ts.isCallExpression(parent)) return false;
  return parent.expression === child || parent.arguments.includes(child as ts.Expression);
}

/** require('axios') or require('axios').default → 'axios'. */
function requiredModule(e: ts.Expression): string | undefined {
  let s = strip(e);
  if (ts.isPropertyAccessExpression(s) && s.name.text === 'default') s = strip(s.expression);
  if (
    ts.isCallExpression(s) &&
    ts.isIdentifier(s.expression) &&
    s.expression.text === 'require' &&
    s.arguments.length === 1 &&
    ts.isStringLiteral(s.arguments[0]!)
  ) {
    return s.arguments[0].text;
  }
  return undefined;
}

/** `exports.foo` / `module.exports.foo` → "foo". */
function commonJsExportName(left: ts.Expression): string | undefined {
  const l = strip(left);
  if (!ts.isPropertyAccessExpression(l)) return undefined;
  const obj = strip(l.expression);
  if (ts.isIdentifier(obj) && obj.text === 'exports') return l.name.text;
  if (
    ts.isPropertyAccessExpression(obj) &&
    obj.name.text === 'exports' &&
    ts.isIdentifier(obj.expression) &&
    obj.expression.text === 'module'
  ) {
    return l.name.text;
  }
  return undefined;
}

/** String literals, template strings and string concatenation: a URL, not an options object. */
function isStringish(e: ts.Expression): boolean {
  const s = strip(e);
  return (
    ts.isStringLiteral(s) ||
    ts.isNoSubstitutionTemplateLiteral(s) ||
    ts.isTemplateExpression(s) ||
    (ts.isBinaryExpression(s) && s.operatorToken.kind === ts.SyntaxKind.PlusToken)
  );
}

/** Name of the nearest named class around `node`. */
function enclosingClassName(node: ts.Node): string | undefined {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isClassLike(p)) return p.name?.text;
  }
  return undefined;
}
