import { config } from './config.ts';
export async function panel(
  path: string,
  method = 'GET',
  body?: unknown,
  client = false,
): Promise<any> {
  const key = client ? config.clientKey : config.applicationKey;
  if (!key) throw new Error('Hosting engine is not configured');
  const response = await fetch(
    config.panel + '/api/' + (client ? 'client' : 'application') + path,
    {
      method,
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Hosting engine request failed (' + response.status + ')');
  if (response.status === 204) return null;
  return response.json();
}
export const resources = (id: string) =>
  panel('/servers/' + id + '/resources', 'GET', undefined, true);
export const power = (id: string, signal: 'start' | 'stop' | 'kill') =>
  panel('/servers/' + id + '/power', 'POST', { signal }, true);
export const command = (id: string, value: string) =>
  panel('/servers/' + id + '/command', 'POST', { command: value }, true);
