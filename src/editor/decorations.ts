import * as vscode from 'vscode';
import { heatRank } from '../core/heat';
import { HEAT_LEVELS, type Finding, type HeatLevel } from '../core/types';

export type PaletteName = 'default' | 'colorblind';

/** RGB per level. The colour-blind palette is Okabe-Ito (blue → sky → yellow → orange → reddish purple). */
export const PALETTES: Record<PaletteName, Record<HeatLevel, [number, number, number]>> = {
  default: {
    great: [59, 130, 246],
    good: [34, 197, 94],
    worse: [234, 179, 8],
    reallyWorse: [249, 115, 22],
    veryBad: [239, 68, 68],
  },
  colorblind: {
    great: [0, 114, 178],
    good: [86, 180, 233],
    worse: [240, 228, 66],
    reallyWorse: [230, 159, 0],
    veryBad: [204, 121, 167],
  },
};

/** For each line, the hottest finding covering it. Lines without findings are absent. */
export function hottestPerLine(findings: readonly Finding[]): Map<number, HeatLevel> {
  const lines = new Map<number, HeatLevel>();
  for (const f of findings) {
    for (let line = f.range.startLine; line <= f.range.endLine; line++) {
      const prev = lines.get(line);
      if (!prev || heatRank(f.heat) > heatRank(prev)) lines.set(line, f.heat);
    }
  }
  return lines;
}

/** Five whole-line decoration types (one per heat level) with a tint, gutter shape and scrollbar mark. */
export class HeatDecorations implements vscode.Disposable {
  private types = new Map<HeatLevel, vscode.TextEditorDecorationType>();
  private palette: PaletteName | undefined;

  constructor(private readonly extensionUri: vscode.Uri) {}

  setPalette(palette: PaletteName): void {
    if (palette === this.palette) return;
    this.disposeTypes();
    this.palette = palette;
    for (const level of HEAT_LEVELS) {
      const [r, g, b] = PALETTES[palette][level];
      this.types.set(
        level,
        vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          backgroundColor: `rgba(${r}, ${g}, ${b}, 0.18)`,
          overviewRulerColor: `rgba(${r}, ${g}, ${b}, 0.9)`,
          overviewRulerLane: vscode.OverviewRulerLane.Right,
          gutterIconPath: vscode.Uri.joinPath(this.extensionUri, 'media', `${level}-${palette}.svg`),
          gutterIconSize: '70%',
        }),
      );
    }
  }

  paint(editor: vscode.TextEditor, findings: readonly Finding[]): void {
    const byLevel = new Map<HeatLevel, vscode.Range[]>(HEAT_LEVELS.map((l) => [l, []]));
    for (const [line, level] of hottestPerLine(findings)) {
      if (line < editor.document.lineCount) byLevel.get(level)!.push(new vscode.Range(line, 0, line, 0));
    }
    for (const [level, type] of this.types) editor.setDecorations(type, byLevel.get(level)!);
  }

  clear(editor: vscode.TextEditor): void {
    for (const type of this.types.values()) editor.setDecorations(type, []);
  }

  private disposeTypes(): void {
    for (const t of this.types.values()) t.dispose();
    this.types.clear();
  }

  dispose(): void {
    this.disposeTypes();
  }
}
