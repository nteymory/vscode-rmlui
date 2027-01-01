'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const scratchRoot = process.env.CODEX_BUILD_OUT ?? root;
fs.mkdirSync(scratchRoot, { recursive: true });

function findCode() {
    if (process.env.RMLUI_VSCODE_PATH) return process.env.RMLUI_VSCODE_PATH;
    if (process.platform !== 'win32') return 'code';
    const result = spawnSync('where.exe', ['code.cmd'], { encoding: 'utf8' });
    const launcher = result.stdout?.trim().split(/\r?\n/)[0];
    if (!launcher) throw new Error('Set RMLUI_VSCODE_PATH to the path to Code.exe.');
    return path.resolve(path.dirname(launcher), '..', 'Code.exe');
}

const directory = fs.mkdtempSync(path.join(scratchRoot, '.rmlui-host-'));
try {
    const workspace = path.join(directory, 'workspace');
    fs.mkdirSync(workspace);
    const args = [
        '--disable-extensions',
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
        '--disable-telemetry',
        '--user-data-dir', path.join(directory, 'profile'),
        '--extensions-dir', path.join(directory, 'extensions'),
        '--extensionDevelopmentPath=' + (process.env.RMLUI_EXTENSION_PATH ?? root),
        '--extensionTestsPath=' + path.join(__dirname, 'host.cjs'),
        workspace,
    ];
    const result = spawnSync(findCode(), args, {
        env: { ...process.env, RMLUI_TEST_WORKSPACE: workspace },
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 120_000,
        windowsHide: true,
    });
    if (result.error) throw result.error;
    if (result.status === 0) {
        console.log(result.stdout.split(/\r?\n/).find((line) => line.startsWith('VS Code ')) ?? '');
    } else {
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
    }
    process.exitCode = result.status ?? 1;
} finally {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
