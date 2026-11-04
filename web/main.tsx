import React, { useEffect, useState, useRef } from 'react';
import {
  ArrowUpRight,
  Copy,
  Globe,
  Terminal,
  SlidersHorizontal,
  HardDrive,
  History,
  Flag,
  X,
  RotateCcw,
  Download,
  Plus,
  Check,
  LoaderCircle,
  Package,
  Layers,
  FileText,
  Blocks,
} from 'lucide-react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { SoftwarePage, ContentPage, ModpacksPage, FilesPage } from './customize.tsx';
const API = 'https://apic.phirmy.com';
type Status = { maintenance: boolean; slots: number; active: number; queued: number };
type Session = {
  user: null | { name: string; email: string; role: string; invited: boolean };
  csrf: string | null;
};
type Server = {
  id: string;
  name: string;
  state: string;
  javaAddress: string;
  bedrockHost: string;
  bedrockPort: number;
  players: number | null;
  memoryBytes: number;
  memoryLimitMiB: number;
  queuePosition: number | null;
  error: string | null;
  settings: Record<string, unknown>;
  software: {
    name: string;
    version: string;
    build: number;
    java: number;
    edition: string;
    geyser: string;
  };
  runtime: { software: string; version: string; build: string; edition: string };
  operation: null | {
    id: string;
    kind: string;
    status: string;
    created_at: string;
    dispatched_at: string | null;
    progress?: string;
  };
};
let csrf = '';
async function api(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(API + path, {
    method,
    credentials: 'include',
    headers: {
      ...(method !== 'GET'
        ? {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrf,
            'Idempotency-Key': crypto.randomUUID(),
          }
        : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  let data: any;
  try {
    data = await response.json();
  } catch {
    throw new Error('The service is temporarily unavailable. Please try again.');
  }
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}
function Brand() {
  return (
    <a className="brand" href="https://mine.phirmy.com">
      <img src="/brand/phirmy-dark.png" alt="Phirmy" />
      <span>mine</span>
    </a>
  );
}
const navIcons: Record<string, React.ElementType> = {
  overview: Globe,
  console: Terminal,
  settings: SlidersHorizontal,
  backups: HardDrive,
  activity: History,
  admin: Flag,
  software: Layers,
  addons: Package,
  modpacks: Blocks,
  files: FileText,
};
function Island() {
  const cubes = Array.from({ length: 7 }, (_, x) => Array.from({ length: 7 }, (_, y) => ({ x, y })))
    .flat()
    .filter(({ x, y }) => !(x === 0 && y < 2) && !(x === 6 && y > 4));
  return (
    <svg
      className="island"
      viewBox="0 0 600 480"
      role="img"
      aria-label="An original block-built island with a cabin, trees, a pond, and flowers"
    >
      <defs>
        <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
          <path d="M32 0H0V32" fill="none" stroke="#c6c0e0" strokeWidth=".5" />
        </pattern>
      </defs>
      <rect x="20" y="20" width="560" height="430" fill="url(#grid)" opacity=".4" />
      <ellipse cx="306" cy="395" rx="187" ry="33" fill="#243e2c" opacity=".09" />
      {cubes.map(({ x, y }) => {
        const a = 300 + (x - y) * 29,
          b = 151 + (x + y) * 15;
        const pond = (x === 4 || x === 5) && (y === 2 || y === 3);
        return (
          <g key={x + ',' + y}>
            <path d={`M${a - 29} ${b}l29 15v45l-29 -15Z`} fill="#967152" />
            <path d={`M${a} ${b + 15}l29 -15v45l-29 15Z`} fill="#74553e" />
            <path
              d={`M${a - 29} ${b}l29 -15 29 15 -29 15Z`}
              fill={pond ? '#82bcb8' : (x + y) % 3 === 0 ? '#9db47a' : '#aeca8b'}
            />
            <path
              d={`M${a - 29} ${b}l29 15 29 -15v8l-29 15 -29 -15Z`}
              fill={pond ? '#6ba7a5' : '#7b9a62'}
            />
          </g>
        );
      })}
      {[
        { x: 183, y: 219 },
        { x: 377, y: 209 },
        { x: 270, y: 153 },
      ].map(({ x, y }, i) => (
        <g key={i}>
          <path d={`M${x - 5} ${y}v-52h10v52l-5 3Z`} fill="#795a42" />
          <path d={`M${x - 32} ${y - 44}l32 -17 32 17 -32 17Z`} fill="#4e7950" />
          <path d={`M${x - 32} ${y - 44}v-35l32 17v35Z`} fill="#466d45" />
          <path d={`M${x} ${y - 27}l32 -17v-35l-32 17Z`} fill="#345c3c" />
          <path d={`M${x - 32} ${y - 79}l32 -17 32 17 -32 17Z`} fill="#82a46c" />
        </g>
      ))}
      <g>
        <path d="M242 258v-58l58 30v58Z" fill="#d7c3a4" />
        <path d="M300 288l58 -30v-58l-58 30Z" fill="#b29b7b" />
        <path d="M232 201l68 -72 68 72 -68 35Z" fill="#5146b5" />
        <path d="M232 201l68 -72v107Z" fill="#9387dc" />
        <path d="M263 269v-31l16 8v31Z" fill="#745c43" />
        <path d="M315 247l19 -10v17l-19 10Z" fill="#e6d69b" />
      </g>
      {[
        { x: 242, y: 302 },
        { x: 358, y: 282 },
        { x: 271, y: 317 },
        { x: 399, y: 263 },
      ].map(({ x, y }, i) => (
        <g key={i}>
          <path d={`M${x} ${y}v-10`} stroke="#537445" strokeWidth="3" />
          <rect x={x - 3} y={y - 14} width="7" height="7" fill={i % 2 ? '#dba67a' : '#f2d083'} />
        </g>
      ))}
      <path d="M91 125h30m-15 -15v30M450 353h30m-15 -15v30" stroke="#afa8cf" strokeWidth="1" />
      <text x="50" y="425" fill="#7a8773" fontFamily="monospace" fontSize="9" letterSpacing="2">
        YOUR NEXT CHAPTER STARTS HERE
      </text>
    </svg>
  );
}
function Footer() {
  return (
    <footer>
      <Brand />
      <span>A little internet, a lot of possibility.</span>
      <a href="mailto:support@phirmy.com">
        Get in touch <ArrowUpRight size={15} aria-hidden="true" />
      </a>
    </footer>
  );
}
function Landing() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    api('/v1/status')
      .then(setStatus)
      .catch(() => {});
  }, []);
  return (
    <>
      <header className="topbar">
        <Brand />
        <nav>
          <a href="#how">How it works</a>
          <a href="#limits">The small print</a>
          <a className="button small" href="https://appc.phirmy.com">
            Your dashboard <ArrowUpRight size={17} aria-hidden="true" />
          </a>
        </nav>
      </header>
      <main>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">
              <span className="dot" /> FREE MINECRAFT HOSTING · INVITE BETA
            </p>
            <h1>
              A little space.
              <br />A whole <em>world.</em>
            </h1>
            <p className="lede">
              For the late-night builds, the questionable bridges, and the friends who always dig
              straight down.
            </p>
            <p className="sublede">
              Your own Minecraft server. Java & Bedrock together.
              <br />
              We take care of the hosting. You make it yours.
            </p>
            <div className="hero-actions">
              <a className="button" href="https://appc.phirmy.com">
                Find your world <ArrowUpRight size={17} aria-hidden="true" />
              </a>
              <span>
                No card. No coins.
                <br />
                Just an invitation.
              </span>
            </div>
            <div className="compat">
              <span>JAVA EDITION</span>
              <Plus size={13} aria-hidden="true" />
              <span>BEDROCK EDITION</span>
              <span className="compat-note">Better together.</span>
            </div>
          </div>
          <div className="hero-art">
            <span className="art-tag">A WORLD OF YOUR OWN / 001</span>
            <Island />
            <div className="art-caption">
              <span>
                Big ideas.
                <br />
                <b>Small beginnings.</b>
              </span>
              <span className="coordinates">
                X 128
                <br />Y 64
                <br />Z −32
              </span>
            </div>
          </div>
        </section>
        <section className="availability">
          <span className={'dot ' + (!status || status.maintenance ? 'amber' : '')} />
          <strong>
            {!status
              ? 'Preparing the next adventure'
              : status.maintenance
                ? 'We’re getting the beta ready'
                : 'A few worlds, carefully hosted'}
          </strong>
          <span>
            {status && !status.maintenance
              ? `${status.active} / ${status.slots} worlds running · ${status.queued} waiting`
              : 'Invitations open after our first flight checks.'}
          </span>
          <a href="https://appc.phirmy.com">
            Check your space <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </section>
        <section className="how" id="how">
          <div>
            <p className="eyebrow">LESS SETUP. MORE ADVENTURE.</p>
            <h2>
              Three small steps.
              <br />
              Then, anything.
            </h2>
          </div>
          <div className="steps">
            {[
              [
                '01',
                'Bring your invitation',
                'Sign in with Google and redeem the invitation sent to your email.',
              ],
              [
                '02',
                'Make a little world',
                'Give your server a name. We prepare Java and Bedrock crossplay for you.',
              ],
              [
                '03',
                'Meet you at spawn',
                'Start your server, share its address, and bring your favourite people.',
              ],
            ].map(([n, title, body]) => (
              <article key={n}>
                <span>{n}</span>
                <div>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
        <section className="limits" id="limits">
          <div>
            <p className="eyebrow">A SHARED LITTLE CORNER</p>
            <h2>
              Free, with room
              <br />
              for each other.
            </h2>
            <p>
              We’re starting small so we can keep things fair. This is a beta for a handful of
              friends per world, with a queue when the node is busy.
            </p>
            <a href="mailto:support@phirmy.com">
              Questions? Say hello <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
          <dl>
            <div>
              <dt>One world</dt>
              <dd>per invited account</dd>
            </div>
            <div>
              <dt>Six players</dt>
              <dd>for your little crew</dd>
            </div>
            <div>
              <dt>2 GB of space</dt>
              <dd>for blocks, bridges & memories</dd>
            </div>
            <div>
              <dt>A fair start queue</dt>
              <dd>worlds sleep when everyone leaves</dd>
            </div>
          </dl>
        </section>
        <section className="last-call">
          <p className="eyebrow">THE FIRST BLOCK IS YOURS.</p>
          <h2>See you on the other side.</h2>
          <a className="button" href="https://appc.phirmy.com">
            Open your dashboard <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </section>
      </main>
      <Footer />
    </>
  );
}
function Progress({ server, onConsole }: { server: Server; onConsole: () => void }) {
  const operation = server.operation;
  const titles: Record<string, string> = {
    requested: 'Request received',
    provisioning: 'Preparing your server files',
    queued: 'Waiting for a free slot',
    starting: 'Minecraft is starting',
    stopping: 'Saving and stopping your world',
  };
  const controls: Record<string, string> = {
    backup: 'Creating your world backup',
    restore: 'Restoring your world backup',
    settings: 'Saving server properties',
    delete: 'Removing your world',
    command: 'Sending your command',
    software: 'Installing server software',
    addon: 'Changing mods or plugins',
    config: 'Saving configuration',
    rollback: 'Restoring recovery checkpoint',
  };
  const active =
    operation ||
    ['requested', 'provisioning', 'queued', 'starting', 'stopping'].includes(server.state);
  if (!active) return null;
  const title =
    (operation && controls[operation.kind]) ||
    (server.state === 'running'
      ? 'Finalizing startup'
      : server.state === 'queued' && operation?.status === 'dispatched'
        ? 'Preparing to start Minecraft'
        : titles[server.state]) ||
    'Processing your request';
  const step =
    server.state === 'running'
      ? 3
      : server.state === 'starting' ||
          (operation?.status === 'dispatched' && operation.kind === 'start')
        ? 2
        : server.state === 'queued'
          ? 1
          : 0;
  return (
    <section className="lifecycle-progress" role="status" aria-live="polite">
      <div className="progress-heading">
        <LoaderCircle size={17} className="spin" aria-hidden="true" />
        <div>
          <strong>
            {title}
            {server.state === 'queued' && server.queuePosition ? ' · #' + server.queuePosition : ''}
          </strong>
          <p>
            {operation?.progress ||
              (server.state === 'starting'
                ? 'Loading Paper, plugins and world chunks. First starts can take a minute.'
                : server.state === 'queued'
                  ? 'Your request is saved. It will start automatically when capacity is available.'
                  : operation?.kind === 'settings'
                    ? 'The changes are being applied to server.properties.'
                    : 'Progress updates automatically; you can follow the server output below.')}
          </p>
        </div>
        <button className="text-button" onClick={onConsole}>
          View console <ArrowUpRight size={14} />
        </button>
      </div>
      {(!operation || ['start', 'provision'].includes(operation.kind)) && (
        <ol className="progress-steps">
          {['Requested', 'Queued', 'Starting', 'Ready'].map((label, index) => (
            <li className={index < step ? 'complete' : index === step ? 'current' : ''} key={label}>
              {index < step ? (
                <Check size={13} />
              ) : (
                <span className="step-number">{index + 1}</span>
              )}
              {label}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
function PropertiesEditor({
  server,
  busy,
  onSave,
}: {
  server: Server;
  busy: boolean;
  onSave: (settings: Record<string, unknown>) => unknown;
}) {
  const [draft, setDraft] = useState<Record<string, unknown>>(server.settings);
  useEffect(() => setDraft(server.settings), [server.id, JSON.stringify(server.settings)]);
  const update = (key: string, value: unknown) => setDraft((old) => ({ ...old, [key]: value }));
  const numeric: [string, string, number, number, string][] = [
    ['max-players', 'Player limit', 1, 6, 'One to six players'],
    ['view-distance', 'View distance', 2, 6, 'Chunks · maximum 6'],
    ['simulation-distance', 'Simulation distance', 2, 4, 'Chunks · maximum 4'],
    ['spawn-protection', 'Spawn protection', 0, 32, 'Blocks · 0 disables protection'],
  ];
  const booleans: [string, string, string][] = [
    ['white-list', 'Whitelist', 'Only approved players can join. Manage names in Live console.'],
    ['force-gamemode', 'Force game mode', 'Apply the selected mode whenever a player joins.'],
    ['allow-flight', 'Allow flight', 'Allow flight without the server kicking players for it.'],
    ['pvp', 'Player versus player', 'Saved world rule, applied automatically on the next start.'],
  ];
  return (
    <section className="panel settings-panel">
      <p className="eyebrow">SERVER CONFIGURATION</p>
      <h2>Server properties</h2>
      <p>Change your world settings, then save while the server is stopped.</p>
      <div className="software-info">
        <div>
          <span>SOFTWARE</span>
          <strong>
            {server.software.name} {server.software.version}{' '}
            <small>build {server.software.build}</small>
          </strong>
        </div>
        <div>
          <span>EDITION</span>
          <strong>{server.software.edition}</strong>
          <small>
            {server.runtime.software === 'crossplay'
              ? 'Geyser ' + server.software.geyser + ' · '
              : ''}
            {server.runtime.edition === 'java'
              ? 'Java ' + server.software.java
              : 'Native Bedrock server'}
          </small>
        </div>
      </div>
      {server.state !== 'offline' && (
        <div className="notice">
          Stop your world before editing these properties. Your files will be preserved.
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(draft);
        }}
      >
        <fieldset disabled={busy || server.state !== 'offline'}>
          <label>
            Welcome message <code>motd</code>
            <input
              value={String(draft.motd ?? '')}
              onChange={(e) => update('motd', e.target.value)}
              maxLength={80}
              required
            />
          </label>
          <div className="property-grid">
            <label>
              Difficulty <code>difficulty</code>
              <select
                value={String(draft.difficulty)}
                onChange={(e) => update('difficulty', e.target.value)}
              >
                {['peaceful', 'easy', 'normal', 'hard'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <label>
              Game mode <code>gamemode</code>
              <select
                value={String(draft.gamemode)}
                onChange={(e) => update('gamemode', e.target.value)}
              >
                {['survival', 'creative', 'adventure', 'spectator'].map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            {numeric.map(([key, label, min, max, hint]) => (
              <label key={key}>
                {label} <code>{key}</code>
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  value={Number(draft[key])}
                  onChange={(e) => update(key, e.target.valueAsNumber)}
                  required
                />
                <small>{hint}</small>
              </label>
            ))}
          </div>
          <div className="property-toggles">
            {booleans.map(([key, label, hint]) => (
              <label className="checkbox" key={key}>
                <input
                  type="checkbox"
                  checked={draft[key] === true}
                  onChange={(e) => update(key, e.target.checked)}
                />
                <span>
                  {label}
                  <small>{hint}</small>
                </span>
              </label>
            ))}
          </div>
          <button className="button" type="submit">
            {busy ? 'Saving…' : 'Save properties'} <ArrowUpRight size={15} />
          </button>
        </fieldset>
      </form>
      <details className="properties-preview">
        <summary>Preview server.properties</summary>
        <pre>
          {Object.entries(draft)
            .filter(([key]) => key !== 'pvp')
            .map(
              ([key, value]) =>
                key + '=' + String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n'),
            )
            .join('\n')}
          {
            '\n# Network, authentication and resource limits are managed by Phirmy.\n# PvP uses the minecraft:pvp world rule on this version.'
          }
        </pre>
      </details>
    </section>
  );
}
function Dashboard() {
  const [session, setSession] = useState<Session>({ user: null, csrf: null }),
    [loaded, setLoaded] = useState(false),
    [status, setStatus] = useState<Status | null>(null),
    [server, setServer] = useState<Server | null>(null),
    [tab, setTab] = useState('overview'),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(''),
    [eula, setEula] = useState(false),
    [invite, setInvite] = useState(sessionStorage.getItem('phirmy-invite') || ''),
    [logs, setLogs] = useState<string[]>([]),
    [operations, setOperations] = useState<any[]>([]),
    [backups, setBackups] = useState<any[]>([]),
    [admin, setAdmin] = useState<any>(null),
    [consoleConnection, setConsoleConnection] = useState('connecting');
  const consoleRef = useRef<HTMLPreElement>(null),
    followConsole = useRef(true),
    seenLogs = useRef(new Set<string>());
  useEffect(() => {
    if (message) {
      const timeout = setTimeout(() => setMessage(''), 6000);
      return () => clearTimeout(timeout);
    }
  }, [message]);
  useEffect(() => {
    if (consoleRef.current && followConsole.current)
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
  }, [logs, tab]);
  async function refresh() {
    const s = await api('/v1/auth/session');
    csrf = s.csrf || '';
    setSession(s);
    setStatus(await api('/v1/status'));
    if (s.user?.invited) {
      const result = await api('/v1/servers');
      setServer(result.servers[0] || null);
    } else {
      setServer(null);
      setLogs([]);
    }
    setLoaded(true);
  }
  useEffect(() => {
    const code = new URLSearchParams(location.search).get('invite');
    if (new URLSearchParams(location.search).has('authError')) {
      setError('Google sign-in could not be completed. Please try again.');
      history.replaceState(null, '', location.pathname);
    }
    if (code) {
      sessionStorage.setItem('phirmy-invite', code);
      setInvite(code);
      history.replaceState(null, '', location.pathname);
    }
    refresh().catch((e) => {
      setError(e.message);
      setLoaded(true);
    });
    const poll = setInterval(() => refresh().catch(() => {}), 5000);
    return () => clearInterval(poll);
  }, []);
  useEffect(() => {
    if (!server) return;
    setLogs([]);
    seenLogs.current.clear();
    setConsoleConnection('connecting');
    const events = new EventSource(API + '/v1/servers/' + server.id + '/events', {
      withCredentials: true,
    });
    events.addEventListener('status', (e) =>
      setServer((old) => (old ? { ...old, ...JSON.parse(e.data) } : old)),
    );
    events.addEventListener('console', (e) =>
      setConsoleConnection(JSON.parse((e as MessageEvent).data).state),
    );
    events.addEventListener('log', (e) => {
      const entry = JSON.parse((e as MessageEvent).data),
        id = entry.id || (e as MessageEvent).lastEventId;
      if (id && seenLogs.current.has(id)) return;
      if (id) seenLogs.current.add(id);
      if (seenLogs.current.size > 600)
        seenLogs.current = new Set([...seenLogs.current].slice(-300));
      setLogs((old) => [...old, String(entry.line)].slice(-300));
    });
    events.onerror = () => setConsoleConnection('reconnecting');
    return () => events.close();
  }, [server?.id]);
  useEffect(() => {
    if (server && tab === 'activity')
      api('/v1/servers/' + server.id + '/operations')
        .then((x) => setOperations(x.operations))
        .catch((e) => setError(e.message));
    if (server && tab === 'backups')
      api('/v1/servers/' + server.id + '/backups')
        .then((x) => setBackups(x.backups))
        .catch((e) => setError(e.message));
    if (tab === 'admin')
      api('/v1/admin/overview')
        .then(setAdmin)
        .catch((e) => setError(e.message));
  }, [tab, server?.id, server?.state]);
  async function action(fn: () => Promise<unknown>, success = 'Request received.') {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await fn();
      setMessage(success);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }
  function operation(kind: string, body?: unknown) {
    if (!server) return;
    return action(
      () => api('/v1/servers/' + server.id + '/' + kind, 'POST', body),
      kind === 'start' ? 'Start requested.' : 'Request received.',
    );
  }
  const u = session.user;
  return (
    <div className="dashboard">
      <aside className="sidebar">
        <Brand />
        <span className="side-label">YOUR LITTLE CORNER</span>
        {[
          ['overview', 'Your world'],
          ['console', 'Live console'],
          ['software', 'Software & editions'],
          ['addons', 'Mods & plugins'],
          ['modpacks', 'Modpacks'],
          ['settings', 'World settings'],
          ['files', 'Configuration files'],
          ['backups', 'Backups'],
          ['activity', 'Activity'],
          ...(u?.role === 'admin' ? [['admin', 'Administration']] : []),
        ].map(([id, label]) => (
          <button
            key={id}
            className={tab === id ? 'nav-item active' : 'nav-item'}
            onClick={() => setTab(id)}
          >
            <span>{React.createElement(navIcons[id], { size: 17, 'aria-hidden': true })}</span>
            {label}
          </button>
        ))}
        <div className="side-bottom">
          <span className="beta-badge">INVITE BETA</span>
          <p>
            Small servers.
            <br />
            Good company.
          </p>
          <a href="mailto:support@phirmy.com">
            Need a hand? <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
      </aside>
      <div className="dashboard-main">
        <header className="dash-header">
          <span>
            YOUR DASHBOARD <span className="slash">/</span> {tab.toUpperCase()}
          </span>
          <div>
            {u ? (
              <>
                <span className="avatar">{u.name[0]}</span>
                <span>{u.name}</span>
                <button
                  className="text-button"
                  onClick={() => action(() => api('/v1/auth/logout', 'POST'), 'Signed out.')}
                >
                  Sign out
                </button>
              </>
            ) : (
              <span className="beta-badge">PHIRMY MINE</span>
            )}
          </div>
        </header>
        <main className="dash-content">
          {error && (
            <div role="alert" className="notice error">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError('')}>
                <X size={17} />
              </button>
            </div>
          )}
          {message && (
            <div role="status" className="notice">
              {message}
            </div>
          )}
          {!loaded ? (
            <div className="empty-state">
              <p className="eyebrow">ONE MOMENT</p>
              <h1>Finding your corner…</h1>
            </div>
          ) : !u ? (
            <section className="login-view">
              <p className="eyebrow">GOOD TO HAVE YOU HERE</p>
              <h1>
                Your next chapter
                <br />
                starts with <em>hello.</em>
              </h1>
              <p>Sign in with the Google account your beta invitation was sent to.</p>
              <a className="button" href={API + '/v1/auth/google'}>
                Continue with Google <ArrowUpRight size={17} aria-hidden="true" />
              </a>
              <p className="fine-print">One account. One world. Yours to make.</p>
              <Island />
            </section>
          ) : !u.invited ? (
            <section className="empty-state">
              <p className="eyebrow">YOU’RE SIGNED IN</p>
              <h1>Got an invitation?</h1>
              <p>
                Use the invitation sent to <strong>{u.email}</strong>. The beta is invite-only while
                we find our feet.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  action(async () => {
                    await api('/v1/invites/redeem', 'POST', { token: invite });
                    sessionStorage.removeItem('phirmy-invite');
                  }, 'Welcome to the beta.');
                }}
              >
                <label>
                  Invitation code
                  <input
                    value={invite}
                    onChange={(e) => setInvite(e.target.value)}
                    required
                    autoComplete="off"
                  />
                </label>
                <button className="button" disabled={busy}>
                  Make yourself at home <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </form>
            </section>
          ) : tab === 'admin' ? (
            <>
              <p className="eyebrow">THE HOST’S DESK</p>
              <h1>
                Keep things <em>growing.</em>
              </h1>
              <div className="admin-grid">
                <section className="panel">
                  <h2>Invite someone</h2>
                  <p>Invitations are email-bound and valid for seven days.</p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      action(
                        () => api('/v1/admin/invites', 'POST', { email: f.get('email') }),
                        'Invitation sent.',
                      );
                    }}
                  >
                    <label>
                      Google account email
                      <input name="email" type="email" required />
                    </label>
                    <button className="button" disabled={busy}>
                      Send invitation <ArrowUpRight size={15} aria-hidden="true" />
                    </button>
                  </form>
                </section>
                <section className="panel">
                  <h2>Node availability</h2>
                  <p>
                    {admin?.node?.maintenance
                      ? 'Admissions paused for maintenance.'
                      : 'Admissions are open.'}
                  </p>
                  <button
                    className="button outline"
                    disabled={busy || !admin}
                    onClick={() =>
                      action(async () => {
                        await api('/v1/admin/maintenance', 'POST', {
                          enabled: !admin.node.maintenance,
                        });
                        setAdmin(await api('/v1/admin/overview'));
                      })
                    }
                  >
                    {admin?.node?.maintenance ? 'Open admissions' : 'Pause admissions'}
                  </button>
                  <p>
                    {admin?.node?.max_slots || 1} enabled slot · {admin?.queue?.length || 0} waiting
                  </p>
                </section>
              </div>
              <section className="panel">
                <h2>Operations needing attention</h2>
                {admin?.failedOperations?.length ? (
                  admin.failedOperations.map((o: any) => (
                    <div className="backup-list" key={o.id}>
                      <strong>
                        {o.name} · {o.kind}
                      </strong>
                      <p>{o.error}</p>
                      <button
                        className="text-button"
                        disabled={busy}
                        onClick={() =>
                          action(async () => {
                            await api('/v1/admin/operations/' + o.id + '/retry', 'POST');
                            setAdmin(await api('/v1/admin/overview'));
                          }, 'Reconciliation requested.')
                        }
                      >
                        Retry safely <RotateCcw size={14} />
                      </button>
                    </div>
                  ))
                ) : (
                  <p>Nothing needs your attention.</p>
                )}
              </section>
              <section className="panel">
                <h2>Hosted worlds</h2>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>World</th>
                        <th>Owner</th>
                        <th>State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {admin?.servers?.map((s: any) => (
                        <tr key={s.id}>
                          <td>{s.name}</td>
                          <td>{s.email}</td>
                          <td>{s.state}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          ) : !server ? (
            <section className="create-view">
              <p className="eyebrow">A BLANK CANVAS, MADE OF BLOCKS</p>
              <h1>
                What will you
                <br />
                call your <em>world?</em>
              </h1>
              <p>
                A cosy crossplay server for you and five friends. Java and Bedrock players can join
                the same adventure.
              </p>
              {status?.maintenance && (
                <div className="notice">
                  We’re preparing the node. You can create your world when admissions open.
                </div>
              )}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  action(
                    () => api('/v1/servers', 'POST', { name, acceptEula: eula }),
                    'Your world is being prepared.',
                  );
                }}
              >
                <label>
                  World name
                  <input
                    placeholder="The slightly crooked cottage"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    minLength={3}
                    maxLength={40}
                    required
                  />
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={eula}
                    onChange={(e) => setEula(e.target.checked)}
                    required
                  />
                  <span>
                    I accept the{' '}
                    <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
                      Minecraft EULA
                    </a>{' '}
                    and understand this is a shared beta.
                  </span>
                </label>
                <button className="button" disabled={busy || !eula || !!status?.maintenance}>
                  Plant the first block <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </form>
            </section>
          ) : (
            <>
              <div className="world-heading">
                <div>
                  <p className="eyebrow">YOUR WORLD, YOUR STORY</p>
                  <h1>{server.name}</h1>
                </div>
                <span className={'state ' + server.state}>
                  <i className="dot" />
                  {server.state}
                </span>
              </div>
              {server.error && <div className="notice error">{server.error}</div>}
              <Progress server={server} onConsole={() => setTab('console')} />
              {tab === 'overview' ? (
                <>
                  <section className="world-banner">
                    <div>
                      <span className="eyebrow">
                        {server.state === 'running'
                          ? 'THE ADVENTURE IS ON'
                          : server.state === 'queued'
                            ? 'A LITTLE PATIENCE'
                            : 'READY WHEN YOU ARE'}
                      </span>
                      <h2>
                        {server.state === 'running'
                          ? 'Meet you at spawn.'
                          : server.state === 'queued'
                            ? `Your turn is coming${server.queuePosition ? ' · #' + server.queuePosition : ''}.`
                            : server.state === 'starting'
                              ? 'Loading your next adventure.'
                              : server.state === 'offline'
                                ? 'A world worth coming back to.'
                                : 'Making room for your world.'}
                      </h2>
                      <p>
                        {server.state === 'offline'
                          ? 'Start your server when you’re ready. It sleeps after ten empty minutes.'
                          : server.state === 'queued'
                            ? 'We’ll start your world when a slot becomes available.'
                            : 'Your dashboard will update as things change.'}
                      </p>
                      <div className="world-actions">
                        <button
                          className="button"
                          disabled={busy || server.state !== 'offline' || !!status?.maintenance}
                          onClick={() => operation('start')}
                        >
                          Start world <ArrowUpRight size={17} aria-hidden="true" />
                        </button>
                        <button
                          className="button outline"
                          disabled={
                            busy || !['running', 'queued', 'starting'].includes(server.state)
                          }
                          onClick={() => operation('stop')}
                        >
                          {server.state === 'queued' ? 'Leave queue' : 'Stop world'}
                        </button>
                      </div>
                    </div>
                    <div className="small-island">
                      <Island />
                    </div>
                  </section>
                  <div className="metrics">
                    <article>
                      <span>PLAYERS</span>
                      <strong>
                        {server.players ?? '—'}{' '}
                        <small>/ {Number(server.settings['max-players'])}</small>
                      </strong>
                    </article>
                    <article>
                      <span>MEMORY</span>
                      <strong>
                        {Math.round(server.memoryBytes / 1048576)}{' '}
                        <small>/ {server.memoryLimitMiB} MiB</small>
                      </strong>
                    </article>
                    <article>
                      <span>EDITION</span>
                      <strong>
                        {server.runtime.edition === 'bedrock' ? 'Bedrock' : 'Java'}{' '}
                        <small>
                          {server.runtime.software === 'crossplay' ? '+ Bedrock · ' : ''}
                          {server.software.version}
                        </small>
                      </strong>
                    </article>
                  </div>
                  <section className="panel connection">
                    <div>
                      <p className="eyebrow">BRING YOUR PEOPLE</p>
                      <h2>One world. Two ways in.</h2>
                    </div>
                    <div className="address" hidden={server.runtime.edition === 'bedrock'}>
                      <span>JAVA EDITION</span>
                      <button
                        title="Copy Java address"
                        onClick={() => {
                          navigator.clipboard.writeText(server.javaAddress);
                          setMessage('Java address copied.');
                        }}
                      >
                        {server.javaAddress}
                        <Copy size={16} aria-hidden="true" />
                      </button>
                    </div>
                    <div
                      className="address"
                      hidden={
                        server.runtime.edition !== 'bedrock' &&
                        server.runtime.software !== 'crossplay'
                      }
                    >
                      <span>BEDROCK EDITION</span>
                      <button
                        title="Copy Bedrock address"
                        onClick={() => {
                          navigator.clipboard.writeText(
                            `${server.bedrockHost}:${server.bedrockPort}`,
                          );
                          setMessage('Bedrock address copied.');
                        }}
                      >
                        {server.bedrockHost}
                        <Copy size={16} aria-hidden="true" />
                      </button>
                      <small>Port: {server.bedrockPort}</small>
                    </div>
                  </section>
                </>
              ) : tab === 'software' ? (
                <SoftwarePage server={server} api={api} perform={action} busy={busy} />
              ) : tab === 'addons' ? (
                <ContentPage server={server} api={api} perform={action} busy={busy} />
              ) : tab === 'modpacks' ? (
                <ModpacksPage server={server} api={api} perform={action} busy={busy} />
              ) : tab === 'files' ? (
                <FilesPage server={server} api={api} perform={action} busy={busy} />
              ) : tab === 'console' ? (
                <section className="panel">
                  <h2>A window into your world</h2>
                  <div className="console-toolbar">
                    <p>Startup output and live server logs. Latest 300 lines.</p>
                    <span className={'console-connection ' + consoleConnection}>
                      <i className="dot" />
                      {consoleConnection === 'connected'
                        ? 'Live'
                        : consoleConnection === 'reconnecting'
                          ? 'Reconnecting…'
                          : 'Connecting…'}
                    </span>
                  </div>
                  <pre
                    ref={consoleRef}
                    onScroll={(e) => {
                      const box = e.currentTarget;
                      followConsole.current =
                        box.scrollHeight - box.scrollTop - box.clientHeight < 70;
                    }}
                    className="console"
                    aria-label="Server console"
                    tabIndex={0}
                  >
                    {logs.length
                      ? logs.join('\n')
                      : consoleConnection === 'reconnecting'
                        ? 'Console connection interrupted. Retrying automatically…'
                        : server.state === 'offline'
                          ? 'Your world is offline. Startup and server output will appear here when it starts.'
                          : 'Connecting to server output… Startup progress is shown above.'}
                  </pre>
                  <form
                    className="command-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      operation('command', { action: f.get('action'), value: f.get('value') });
                    }}
                  >
                    <select name="action" aria-label="Action">
                      <option value="raw">Server command</option>
                      <option value="say">Say something</option>
                      <option value="whitelist-add">Whitelist add</option>
                      <option value="whitelist-remove">Whitelist remove</option>
                      <option value="op">Make operator</option>
                      <option value="deop">Remove operator</option>
                    </select>
                    <input
                      name="value"
                      aria-label="Message or player name"
                      placeholder="Command, message or player name"
                      required
                      maxLength={500}
                    />
                    <button className="button" disabled={busy || server.state !== 'running'}>
                      Send <ArrowUpRight size={15} aria-hidden="true" />
                    </button>
                  </form>
                </section>
              ) : tab === 'settings' ? (
                <div>
                  <PropertiesEditor
                    server={server}
                    busy={busy || !!server.operation}
                    onSave={(settings) => operation('settings', settings)}
                  />
                  <section className="panel">
                    <div className="danger-zone">
                      <h3>Time for a fresh start?</h3>
                      <p>
                        Deleting your world removes its active files. Download a world backup first.
                      </p>
                      <button
                        className="text-button danger"
                        disabled={busy}
                        onClick={() => {
                          const value = prompt('Type your world name to delete it permanently:');
                          if (value === server.name) operation('delete', { confirmName: value });
                        }}
                      >
                        Delete this world
                      </button>
                    </div>
                  </section>
                </div>
              ) : tab === 'backups' ? (
                <section className="panel">
                  <h2>Keep the memories</h2>
                  <p>
                    Create a consistent world backup while your server is stopped. One manual backup
                    is kept per server; nightly recovery backups are managed separately.
                  </p>
                  <button
                    className="button"
                    disabled={busy || server.state !== 'offline'}
                    onClick={() => operation('backup')}
                  >
                    Create backup <ArrowUpRight size={15} aria-hidden="true" />
                  </button>
                  <div className="backup-list">
                    {backups.length ? (
                      backups.map((b) => (
                        <article key={b.id}>
                          <div>
                            <strong>World backup</strong>
                            <p>
                              {new Date(b.created_at).toLocaleString()} · {b.status}
                            </p>
                          </div>
                          <div>
                            {b.status === 'ready' && (
                              <a
                                className="text-button"
                                href={
                                  API +
                                  '/v1/servers/' +
                                  server.id +
                                  '/backups/' +
                                  b.id +
                                  '/download'
                                }
                              >
                                Download <Download size={14} aria-hidden="true" />
                              </a>
                            )}
                            <button
                              className="text-button"
                              disabled={busy || b.status !== 'ready' || server.state !== 'offline'}
                              onClick={() => {
                                if (confirm('Restore this backup and replace your current world?'))
                                  operation('restore', {
                                    backupId: b.id,
                                    confirmName: server.name,
                                  });
                              }}
                            >
                              Restore <RotateCcw size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </article>
                      ))
                    ) : (
                      <p className="muted">No manual backups yet.</p>
                    )}
                  </div>
                </section>
              ) : (
                <section className="panel">
                  <h2>The little things happening</h2>
                  <div className="activity-list">
                    {operations.length ? (
                      operations.map((o) => (
                        <article key={o.id}>
                          <span className="activity-dot" />
                          <div>
                            <strong>{o.kind}</strong>
                            <p>
                              {o.status}
                              {o.error ? ' · ' + o.error : ''}
                            </p>
                          </div>
                          <time>{new Date(o.created_at).toLocaleString()}</time>
                        </article>
                      ))
                    ) : (
                      <p>Your world’s activity will appear here.</p>
                    )}
                  </div>
                </section>
              )}
            </>
          )}
        </main>
        <div className="dash-footer">
          PHIRMY MINE <span>A little space for a world of your own.</span>
          <a href="mailto:support@phirmy.com">
            Support <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}
const isDashboard =
  location.hostname.startsWith('appc.') || location.pathname.startsWith('/dashboard');
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{isDashboard ? <Dashboard /> : <Landing />}</React.StrictMode>,
);
