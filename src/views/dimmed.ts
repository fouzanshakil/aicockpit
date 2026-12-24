import * as vscode from 'vscode';

const SCHEME = 'aicockpit-dim';

/** Rows whose resourceUri comes from here are drawn in the theme's lighter "disabled" colour. */
export const dimUri = (id: string) => vscode.Uri.from({ scheme: SCHEME, path: '/' + encodeURIComponent(id) });
export const DIM = new vscode.ThemeColor('disabledForeground');

export const dimProvider: vscode.FileDecorationProvider = {
  provideFileDecoration: (uri) => (uri.scheme === SCHEME ? { color: DIM } : undefined),
};
