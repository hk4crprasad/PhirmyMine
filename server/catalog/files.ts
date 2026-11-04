import { spawn } from 'node:child_process';
export async function configurationHelper(action: 'list' | 'read', uuid: string, path?: string) {
  return new Promise<any>((resolve, reject) => {
    const child = spawn(
      'sudo',
      [
        '-n',
        '/usr/local/sbin/phirmy-artifacts',
        action,
        uuid,
        '00000000-0000-4000-8000-000000000000',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let output = '';
    child.stdout.on('data', (data) => {
      output += data.toString();
      if (output.length > 2 * 1024 * 1024) child.kill();
    });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0) throw new Error('Configuration file unavailable');
        resolve(JSON.parse(output));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(JSON.stringify({ path }));
  });
}
