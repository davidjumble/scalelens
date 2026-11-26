import * as vscode from 'vscode';
import { DEFAULT_CONFIG, mergeConfig, parseConfigText, validateConfig, type PartialConfig, type ScalelensConfig } from '../core/config';

export const CONFIG_FILE = 'scalelens.config.json';

/**
 * Effective config = defaults ← scalelens.config.json (workspace root) ← `scalelens.*` settings.
 * An invalid file shows one warning (per distinct problem) and falls back to defaults.
 */
export class ConfigLoader implements vscode.Disposable {
  private fileLayer: PartialConfig = {};
  private lastWarning: string | undefined;
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  readonly onDidChange = this.emitter.event;

  constructor(private readonly log: vscode.OutputChannel) {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, CONFIG_FILE));
      const reload = () => void this.reload();
      this.disposables.push(watcher, watcher.onDidChange(reload), watcher.onDidCreate(reload), watcher.onDidDelete(reload));
    }
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('scalelens')) this.emitter.fire();
      }),
    );
  }

  configUri(): vscode.Uri | undefined {
    const folder = vscode.workspace.workspaceFolders?.[0];
    return folder ? vscode.Uri.joinPath(folder.uri, CONFIG_FILE) : undefined;
  }

  get config(): ScalelensConfig {
    return mergeConfig(this.fileLayer, this.settingsLayer());
  }

  async reload(): Promise<void> {
    this.fileLayer = await this.readFile();
    this.emitter.fire();
  }

  private async readFile(): Promise<PartialConfig> {
    const uri = this.configUri();
    if (!uri) return {};
    let text: string;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      this.lastWarning = undefined; // no file: defaults, silently
      return {};
    }
    const result = parseConfigText(text);
    if (result.ok) {
      this.lastWarning = undefined;
      return result.value;
    }
    const problem = result.errors.join(' ');
    this.log.appendLine(`[config] ${CONFIG_FILE} is invalid, using defaults: ${problem}`);
    if (problem !== this.lastWarning) {
      this.lastWarning = problem;
      void vscode.window.showWarningMessage(`Scalelens: ${CONFIG_FILE} is invalid, using defaults. ${result.errors[0]}`);
    }
    return {};
  }

  /** `scalelens.*` settings that override config fields. null/unset settings are ignored. */
  private settingsLayer(): PartialConfig {
    const s = vscode.workspace.getConfiguration('scalelens');
    const num = (key: string) => s.get<number | null>(key) ?? undefined;
    const raw: Record<string, unknown> = {};
    const levels = s.get<number[] | null>('loadLevels');
    if (levels) raw.loadLevels = levels;
    const downstream = { rateLimitRps: num('downstream.rateLimitRps'), p99LatencyMs: num('downstream.p99LatencyMs') };
    if (downstream.rateLimitRps !== undefined || downstream.p99LatencyMs !== undefined) {
      raw.downstream = Object.fromEntries(Object.entries(downstream).filter(([, v]) => v !== undefined));
    }
    const timeoutMs = num('lambda.timeoutMs');
    if (timeoutMs !== undefined) raw.lambda = { timeoutMs };
    const http = num('defaultHttpTimeoutMs');
    if (http !== undefined) raw.defaultHttpTimeoutMs = http;

    const result = validateConfig(raw);
    if (result.ok) return result.value;
    this.log.appendLine(`[config] ignoring invalid scalelens.* settings: ${result.errors.join(' ')}`);
    return {};
  }

  /** Opens scalelens.config.json, creating it with the defaults if it doesn't exist. */
  async openConfigFile(): Promise<void> {
    const uri = this.configUri();
    if (!uri) {
      void vscode.window.showErrorMessage('Scalelens: open a folder first; the config lives in the workspace root.');
      return;
    }
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      const defaults = { ...DEFAULT_CONFIG };
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(defaults, null, 2) + '\n'));
    }
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
