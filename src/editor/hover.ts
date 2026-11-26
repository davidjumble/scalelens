import * as vscode from 'vscode';
import { formatFindingMarkdown } from '../core/format';
import { heatRank } from '../core/heat';
import type { Finding } from '../core/types';

export type FindingLookup = (document: vscode.TextDocument) => { findings: readonly Finding[]; load: number } | undefined;

/** Hovering anywhere on a tinted line explains every finding on it, hottest first. */
export class HeatHoverProvider implements vscode.HoverProvider {
  constructor(private readonly lookup: FindingLookup) {}

  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const entry = this.lookup(document);
    if (!entry) return undefined;
    const here = entry.findings
      .filter((f) => f.range.startLine <= position.line && position.line <= f.range.endLine)
      .sort((a, b) => heatRank(b.heat) - heatRank(a.heat));
    if (here.length === 0) return undefined;
    const md = new vscode.MarkdownString(here.map((f) => formatFindingMarkdown(f, entry.load)).join('\n\n---\n\n'));
    return new vscode.Hover(md, document.lineAt(position.line).range);
  }
}
