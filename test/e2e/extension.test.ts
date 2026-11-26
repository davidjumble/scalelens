import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';

interface Finding { ruleId: string; heat: string; range: { startLine: number } }
interface ScalelensApi { findings(uri: vscode.Uri): readonly Finding[] | undefined; load(): number }

const fixtures = path.resolve(__dirname, '../../../test/fixtures');

async function waitFor<T>(get: () => T | undefined, what: string, ms = 10000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('Scalelens extension', () => {
  let api: ScalelensApi;
  let uri: vscode.Uri;

  before(async () => {
    uri = vscode.Uri.file(path.join(fixtures, 'bad-handler.ts'));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'scalelens');
    assert.ok(ext, 'extension is installed');
    api = (await ext.activate()) as ScalelensApi;
  });

  it('activates', () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'scalelens');
    assert.equal(ext?.isActive, true);
  });

  it('produces diagnostics for the bad fixture, including unbounded-fanout', async () => {
    const diags = await waitFor(() => {
      const d = vscode.languages.getDiagnostics(uri).filter((x) => x.source === 'Scalelens');
      return d.some((x) => x.code === 'unbounded-fanout') ? d : undefined;
    }, 'unbounded-fanout diagnostic');
    assert.ok(diags.some((d) => d.code === 'http-no-timeout'));
    assert.ok(diags.some((d) => d.code === 'sqs-no-partial-batch'));
  });

  it('changing the load via the command changes a finding level', async () => {
    const fanoutHeat = () => api.findings(uri)?.find((f) => f.ruleId === 'unbounded-fanout')?.heat;
    await vscode.commands.executeCommand('scalelens.setLoad', 10);
    assert.equal(api.load(), 10);
    assert.equal(fanoutHeat(), 'great');
    await vscode.commands.executeCommand('scalelens.setLoad', 1000);
    assert.equal(fanoutHeat(), 'veryBad');
    const fanoutDiag = vscode.languages.getDiagnostics(uri).find((d) => d.code === 'unbounded-fanout');
    assert.equal(fanoutDiag?.severity, vscode.DiagnosticSeverity.Error);
  });

  it('shows a hover with the load ladder', async () => {
    const line = api.findings(uri)!.find((f) => f.ruleId === 'unbounded-fanout')!.range.startLine;
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, new vscode.Position(line, 10));
    const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value))).join('\n');
    assert.match(text, /Very bad at 1,000 msgs/);
    assert.match(text, /10 → .* · 100 → .* · 1,000 → .* · 10,000 →/);
  });
});
