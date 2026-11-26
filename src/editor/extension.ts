import * as vscode from 'vscode';
import { analyse } from '../core/analyse';
import type { Finding } from '../core/types';
import { ConfigLoader } from './configLoader';
import { HeatDecorations, type PaletteName } from './decorations';
import { toDiagnostics } from './diagnostics';
import { HeatHoverProvider } from './hover';
import { LoadStatusBar, pickLoad } from './statusBar';

const LANGUAGES = ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'];
const LOAD_STATE_KEY = 'scalelens.load';
const DEBOUNCE_MS = 300;

/** Returned from activate() so the e2e tests can inspect results. */
export interface ScalelensApi {
  findings(uri: vscode.Uri): readonly Finding[] | undefined;
  load(): number;
}

export async function activate(context: vscode.ExtensionContext): Promise<ScalelensApi> {
  const log = vscode.window.createOutputChannel('Scalelens');
  const config = new ConfigLoader(log);
  const decorations = new HeatDecorations(context.extensionUri);
  const diagnostics = vscode.languages.createDiagnosticCollection('scalelens');
  const statusBar = new LoadStatusBar();
  const results = new Map<string, { findings: Finding[]; load: number }>();
  const timers = new Map<string, NodeJS.Timeout>();
  context.subscriptions.push(log, config, decorations, diagnostics, statusBar);

  const settings = () => vscode.workspace.getConfiguration('scalelens');
  const enabled = () => settings().get<boolean>('enabled', true);
  const heatMapOn = () => settings().get<boolean>('heatMap', true);
  const currentLoad = (): number =>
    settings().get<number | null>('load') ?? context.workspaceState.get<number>(LOAD_STATE_KEY) ?? config.config.defaultLoad;

  const isCandidate = (doc: vscode.TextDocument) => LANGUAGES.includes(doc.languageId) && doc.uri.scheme !== 'output';

  function analyseEditor(editor: vscode.TextEditor): void {
    const doc = editor.document;
    if (!isCandidate(doc)) return;
    const key = doc.uri.toString();
    if (!enabled()) {
      results.delete(key);
      diagnostics.delete(doc.uri);
      decorations.clear(editor);
      return;
    }
    const load = currentLoad();
    let findings: Finding[];
    try {
      findings = analyse(doc.getText(), doc.fileName, config.config, load);
    } catch (e) {
      // Never crash the extension: log, show nothing for this file.
      log.appendLine(`[analyse] ${doc.fileName}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      findings = [];
    }
    results.set(key, { findings, load });
    diagnostics.set(doc.uri, toDiagnostics(findings));
    if (heatMapOn()) decorations.paint(editor, findings);
    else decorations.clear(editor);
  }

  function refreshAll(): void {
    decorations.setPalette(settings().get<PaletteName>('palette', 'default'));
    statusBar.update(currentLoad(), enabled());
    for (const editor of vscode.window.visibleTextEditors) analyseEditor(editor);
  }

  function scheduleDocument(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        for (const editor of vscode.window.visibleTextEditors) if (editor.document === doc) analyseEditor(editor);
      }, DEBOUNCE_MS),
    );
  }

  async function setLoad(arg?: unknown): Promise<void> {
    const load = typeof arg === 'number' && arg > 0 ? arg : await pickLoad(config.config.loadLevels, currentLoad());
    if (load === undefined) return;
    await context.workspaceState.update(LOAD_STATE_KEY, load);
    if (settings().get<number | null>('load') != null) {
      void vscode.window.showInformationMessage('Scalelens: the `scalelens.load` setting overrides the picked load. Clear it to use the picker.');
    }
    refreshAll();
  }

  async function toggleHeatMap(): Promise<void> {
    const inspected = settings().inspect<boolean>('heatMap');
    const target = inspected?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    await settings().update('heatMap', !heatMapOn(), target);
    // onDidChangeConfiguration triggers the repaint.
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('scalelens.setLoad', setLoad),
    vscode.commands.registerCommand('scalelens.toggleHeatMap', toggleHeatMap),
    vscode.commands.registerCommand('scalelens.openConfig', () => config.openConfigFile()),
    vscode.languages.registerHoverProvider(
      LANGUAGES.map((language) => ({ language })),
      new HeatHoverProvider((doc) => (enabled() ? results.get(doc.uri.toString()) : undefined)),
    ),
    vscode.window.onDidChangeActiveTextEditor((editor) => editor && analyseEditor(editor)),
    vscode.window.onDidChangeVisibleTextEditors(() => refreshAll()),
    vscode.workspace.onDidChangeTextDocument((e) => isCandidate(e.document) && scheduleDocument(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      results.delete(doc.uri.toString());
      diagnostics.delete(doc.uri);
    }),
    config.onDidChange(() => refreshAll()),
    { dispose: () => timers.forEach((t) => clearTimeout(t)) },
  );

  await config.reload(); // reads scalelens.config.json, then fires onDidChange → refreshAll()
  refreshAll();
  log.appendLine('Scalelens activated.');

  return {
    findings: (uri) => results.get(uri.toString())?.findings,
    load: currentLoad,
  };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}
