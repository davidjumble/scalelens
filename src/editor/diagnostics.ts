import * as vscode from 'vscode';
import type { Finding, HeatLevel } from '../core/types';

/** veryBad → Error, reallyWorse → Warning, worse → Information. good/great only get a tint. */
export function severityFor(heat: HeatLevel): vscode.DiagnosticSeverity | undefined {
  switch (heat) {
    case 'veryBad':
      return vscode.DiagnosticSeverity.Error;
    case 'reallyWorse':
      return vscode.DiagnosticSeverity.Warning;
    case 'worse':
      return vscode.DiagnosticSeverity.Information;
    default:
      return undefined;
  }
}

export function toDiagnostics(findings: readonly Finding[]): vscode.Diagnostic[] {
  const out: vscode.Diagnostic[] = [];
  for (const f of findings) {
    const severity = severityFor(f.heat);
    if (severity === undefined) continue;
    const r = f.range;
    const d = new vscode.Diagnostic(new vscode.Range(r.startLine, r.startCol, r.endLine, r.endCol), f.message, severity);
    d.source = 'Scalelens';
    d.code = f.ruleId;
    out.push(d);
  }
  return out;
}
