import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext): void {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.text = '$(pulse) Scalelens: 100 msgs';
  item.tooltip = 'Scalelens: messages per invocation';
  item.show();
  context.subscriptions.push(item);
}

export function deactivate(): void {
  // Nothing to clean up: everything is registered on context.subscriptions.
}
