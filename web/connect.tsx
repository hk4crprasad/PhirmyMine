import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Link2,
  RefreshCw,
  ShieldCheck,
  ArrowRight,
  Monitor,
  Smartphone,
} from 'lucide-react';
type Props = {
  server: any;
  api: (path: string, method?: string, body?: any) => Promise<any>;
  perform: (job: () => Promise<any>, message?: string) => Promise<void>;
  busy: boolean;
};
export function CopyValue({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false),
    [error, setError] = useState(false);
  return (
    <div className="copy-value">
      <code>{value}</code>
      <button
        type="button"
        className="icon-button"
        aria-label={label || 'Copy ' + value}
        title={copied ? 'Copied' : label || 'Copy'}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setError(false);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            setError(true);
          }
        }}
      >
        {copied ? <Check size={17} /> : <Copy size={17} />}
      </button>
      <span role="status" className={error ? 'copy-error' : 'sr-only'}>
        {error ? 'Select the text to copy it.' : copied ? 'Copied to clipboard' : ''}
      </span>
    </div>
  );
}
export function ConnectionGuide({ server }: { server: any }) {
  const native = server.runtime.edition === 'bedrock',
    cross = server.runtime.software === 'crossplay';
  const [edition, setEdition] = useState(native ? 'bedrock' : 'java');
  useEffect(() => setEdition(native ? 'bedrock' : 'java'), [server.id, native, cross]);
  return (
    <details className="connect-guide">
      <summary>
        <Link2 size={17} />
        How to join your server
        <ArrowRight size={16} />
      </summary>
      <div className="guide-body">
        {cross && (
          <div className="tab-buttons" role="group" aria-label="Your Minecraft edition">
            <button
              type="button"
              className={edition === 'java' ? 'active' : ''}
              onClick={() => setEdition('java')}
            >
              <Monitor size={16} />
              Java
            </button>
            <button
              type="button"
              className={edition === 'bedrock' ? 'active' : ''}
              onClick={() => setEdition('bedrock')}
            >
              <Smartphone size={16} />
              Bedrock
            </button>
          </div>
        )}
        {(edition === 'java' ? server.javaAddress : server.bedrockHost) ? (
          <ol className="setup-steps">
            <li>
              <strong>Start your server</strong>
              <p>Wait for the status to say Running. You can follow startup in Live console.</p>
            </li>
            <li>
              <strong>
                {edition === 'java'
                  ? 'Open Multiplayer → Add Server'
                  : 'Open Play → Servers → Add Server'}
              </strong>
              <p>
                {edition === 'bedrock' && cross
                  ? 'Use Minecraft Bedrock Edition with a client version supported by this server.'
                  : 'Use Minecraft ' + server.runtime.version}
                {edition === 'java' &&
                ['forge', 'fabric', 'neoforge'].includes(server.runtime.software)
                  ? ' with the matching loader and any required client mods.'
                  : '.'}
              </p>
            </li>
            <li>
              <strong>
                {edition === 'java'
                  ? 'Paste the server address'
                  : 'Enter the address and port separately'}
              </strong>
              <CopyValue value={edition === 'java' ? server.javaAddress : server.bedrockHost} />
              {edition === 'bedrock' && (
                <>
                  <small>Port</small>
                  <CopyValue value={String(server.bedrockPort)} />
                  <p>Some consoles require an additional supported method to add custom servers.</p>
                </>
              )}
            </li>
          </ol>
        ) : (
          <div className="notice" role="status">
            {server.address?.hostname ? (
              <>
                <strong>{server.address.hostname}</strong> is being prepared. Joining details will
                appear here when the address is ready.
              </>
            ) : (
              'Choose your server address in Server address to get joining details.'
            )}
          </div>
        )}
        {server.state !== 'running' && (
          <p className="notice">Your server is {server.state}. Start it before joining.</p>
        )}
      </div>
    </details>
  );
}
export function AddressPage({ server, api, perform, busy }: Props) {
  const [data, setData] = useState<any>(null),
    [slug, setSlug] = useState(''),
    [error, setError] = useState('');
  const load = () =>
    api('/v1/servers/' + server.id + '/address').then((v) => {
      setData(v);
      setError('');
      setSlug(v.address?.slug || '');
    });
  useEffect(() => {
    let active = true;
    const update = () =>
      api('/v1/servers/' + server.id + '/address')
        .then((v) => {
          if (active) {
            setData(v);
            setError('');
            setSlug((old) => old || v.address?.slug || '');
          }
        })
        .catch(() => active && setError('Connection interrupted. Retrying automatically…'));
    update();
    const timer = setInterval(update, 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [server.id]);
  const valid = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(slug),
    changed = slug !== data?.address?.slug;
  return (
    <section className="panel address-setup">
      <p className="eyebrow">A LITTLE PLACE ON THE INTERNET</p>
      <h2>Your server address</h2>
      <p>Pick a name to share with friends. Your address stays the same when the server sleeps.</p>
      {error && <div className="notice error">{error}</div>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          perform(async () => {
            await api('/v1/servers/' + server.id + '/address', 'POST', { slug });
            await load();
          }, 'Address saved. DNS setup will continue in the background.');
        }}
      >
        <label htmlFor="server-slug">Choose your address</label>
        <div className="address-input">
          <Globe size={20} />
          <input
            id="server-slug"
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            minLength={3}
            maxLength={32}
            pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]"
            placeholder="your-name"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
          <span>.mc.phirmy.com</span>
        </div>
        <small>
          3–32 lowercase letters, numbers or hyphens. Start and end with a letter or number.
        </small>
        <div className="form-actions">
          <button className="button" disabled={busy || !valid || !changed}>
            <Check size={16} />
            Save address
          </button>
          <span aria-live="polite">
            {valid ? slug + '.mc.phirmy.com' : 'Choose an address above'}
          </span>
        </div>
      </form>
      {data?.address && (
        <div className="address-result">
          <div className="section-heading">
            <h3>
              <ShieldCheck size={19} />
              {data.address.state === 'ready' ? 'Address ready' : 'Setting up your address'}
            </h3>
          </div>
          <CopyValue value={data.address.hostname} />
          <p>
            {data.address.state === 'ready'
              ? server.runtime.edition === 'bedrock'
                ? 'Your Bedrock server address is ready.'
                : 'Java players can use this address without typing a port.'
              : data.automatic
                ? 'DNS records are created automatically. This usually takes a few minutes.'
                : 'Address setup is waiting for the hosting administrator.'}{' '}
            {(server.runtime.edition === 'bedrock' || server.runtime.software === 'crossplay') && (
              <>
                Bedrock players use port <strong>{data.bedrockPort}</strong>.
              </>
            )}
          </p>
          {data.address.error && (
            <p className="muted">
              We’re still setting up this address. We’ll retry automatically; contact support if it
              stays pending.
            </p>
          )}
        </div>
      )}
      <ConnectionGuide server={server} />
    </section>
  );
}
