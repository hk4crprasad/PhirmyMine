import { spawn } from 'node:child_process';
export type ReadAction = 'tree' | 'document' | 'players' | 'worlds' | 'world';
export async function managementRead(
  action: ReadAction,
  uuid: string,
  path?: string,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const command = ['tree', 'document'].includes(action) ? 'live-' + action : action;
    const child = spawn('sudo', ['-n', '/usr/local/sbin/phirmy-management', command, uuid], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.stdout.on('data', (data) => {
      output += data.toString();
      if (output.length > 2 * 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error('Game file is unavailable or protected');
        resolve(JSON.parse(output));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(JSON.stringify({ path }));
  });
}
