import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const root = path.resolve(__dirname, '..', '..');
const scratchRoot = process.env.CODEX_BUILD_OUT ?? root;
fs.mkdirSync(scratchRoot, { recursive: true });

function findWindowsCode(): string {
    const result = spawnSync('where.exe', ['code.cmd'], { encoding: 'utf8' });
    const executable = result.stdout?.trim().split(/\r?\n/)
        .filter(Boolean)
        .map((launcher) => path.resolve(path.dirname(launcher), '..', 'Code.exe'))
        .find((candidate) => fs.existsSync(candidate));
    if (!executable) throw new Error('Set RMLUI_VSCODE_PATH to the path to Code.exe.');
    return executable;
}

function findCode(): string {
    return process.env.RMLUI_VSCODE_PATH || (process.platform === 'win32' ? findWindowsCode() : 'code');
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
        '--extensionTestsPath=' + path.join(__dirname, 'host.js'),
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
        const proof = result.stdout.split(/\r?\n/).find((line) =>
            /^VS Code [\d.]+: language isolation, .+ passed\.$/.test(line));
        if (!proof) throw new Error('VS Code exited before the RmlUi host checks reported success.');
        console.log(proof);
    } else {
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
    }
    process.exitCode = result.status ?? 1;
} finally {
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
