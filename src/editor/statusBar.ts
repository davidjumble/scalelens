import * as vscode from 'vscode';
import { formatNumber } from '../core/heat';

/** "$(pulse) Scalelens: 100 msgs" on the left; click → pick a load level. */
export class LoadStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('scalelens.load', vscode.StatusBarAlignment.Left, 100);

  constructor() {
    this.item.name = 'Scalelens load';
    this.item.command = 'scalelens.setLoad';
    this.item.tooltip = 'Scalelens: messages per Lambda invocation. Click to change.';
  }

  update(load: number, enabled: boolean): void {
    this.item.text = `$(pulse) Scalelens: ${formatNumber(load)} msgs`;
    if (enabled) this.item.show();
    else this.item.hide();
  }

  dispose(): void {
    this.item.dispose();
  }
}

/** QuickPick over the configured load levels. Resolves to undefined if cancelled. */
export async function pickLoad(levels: readonly number[], current: number): Promise<number | undefined> {
  const items = levels.map((l) => ({
    label: `${formatNumber(l)} msgs`,
    description: l === current ? 'current' : undefined,
    load: l,
  }));
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Scalelens: messages per invocation',
    placeHolder: 'Pick the load to visualise',
  });
  return picked?.load;
}
