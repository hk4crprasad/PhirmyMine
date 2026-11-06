import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import {
  Users,
  UserX,
  LogOut,
  RefreshCw,
  LoaderCircle,
  LockKeyhole,
  Folder,
  FileText,
  UserPlus,
  Trash2,
  Save,
  Search,
  X,
  CodeXml,
  Download,
  AlertCircle,
  Globe,
  ShieldCheck,
} from 'lucide-react';
type Props = {
  server: any;
  api: (path: string, method?: string, body?: any) => Promise<any>;
  perform: (task: () => Promise<any>, message?: string) => Promise<void>;
  busy: boolean;
};
const FileEditor = lazy(() => import('./file-editor.tsx'));
const base = (s: any) => '/v1/servers/' + s.id;
const labels: Record<string, string> = {
  start: 'Start the server',
  stop: 'Stop and restart',
  console: 'Read console and run game commands',
  logs: 'Read console output and download logs',
  options: 'Change game options',
  software: 'Change software, edition and reinstall',
  content: 'Install mods and plugins',
  players: 'Manage operators, whitelist and bans',
  files: 'Read and change configuration files',
  worlds: 'Browse and regenerate worlds',
  backups: 'Create, download and restore backups',
  domains: 'Configure custom domains',
};
export function AccessPage({ server, api, perform, busy }: Props) {
  const [data, setData] = useState<any>({ members: [], capabilities: [] }),
    [email, setEmail] = useState(''),
    [selected, setSelected] = useState<string[]>(['start', 'stop']),
    [error, setError] = useState('');
  const load = () => api(base(server) + '/access').then(setData);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [server.id]);
  return (
    <section className="panel">
      <p className="eyebrow">YOUR SERVER, YOUR PEOPLE</p>
      <h2>Shared access</h2>
      <p>
        Give an invited Google account only the controls it needs. Your sign-in stays private.
        Software, content, world and backup permissions can change your world; grant them only to
        people you trust.
      </p>
      {error && <div className="notice error">{error}</div>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          perform(async () => {
            await api(base(server) + '/access', 'POST', { email, permissions: selected });
            setEmail('');
            await load();
          }, 'Shared access saved.');
        }}
      >
        <label>
          Google account email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            placeholder="friend@example.com"
          />
        </label>
        <div className="property-grid">
          {data.capabilities.map((cap: string) => (
            <label className="checkbox" key={cap}>
              <input
                type="checkbox"
                checked={selected.includes(cap)}
                onChange={(e) =>
                  setSelected((old) =>
                    e.target.checked ? [...old, cap] : old.filter((v) => v !== cap),
                  )
                }
              />
              <span>{labels[cap] || cap}</span>
            </label>
          ))}
        </div>
        <button className="button" disabled={busy}>
          <UserPlus size={16} />
          Save access
        </button>
      </form>
      <h3>People with access</h3>
      {!data.members.length && <p>No one else has access yet.</p>}
      {data.members.map((member: any) => {
        const permissions =
          typeof member.permissions === 'string'
            ? JSON.parse(member.permissions)
            : member.permissions;
        return (
          <div className="catalog-row" key={member.user_id}>
            <div>
              <strong>{member.name}</strong>
              <small>{member.email}</small>
              <p>
                {permissions
                  .filter((v: string) => v !== 'view')
                  .map((v: string) => labels[v] || v)
                  .join(' · ') || 'View only'}
              </p>
            </div>
            <div className="row-actions">
              <button
                className="text-button"
                onClick={() => {
                  setEmail(member.email);
                  setSelected(permissions.filter((v: string) => v !== 'view'));
                }}
              >
                Edit
              </button>
              <button
                className="text-button danger"
                disabled={busy}
                aria-label={'Revoke access for ' + member.email}
                onClick={() =>
                  perform(async () => {
                    await api(base(server) + '/access/' + member.user_id, 'DELETE');
                    await load();
                  }, 'Access revoked. Active console views close on their next permission check.')
                }
              >
                <Trash2 size={16} />
                Revoke
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
export function FileBrowserPage({
  server,
  api,
  perform,
  busy,
  navigate,
}: Props & { navigate: (tab: string) => void }) {
  const [path, setPath] = useState(''),
    [entries, setEntries] = useState<any[]>([]),
    [document, setDocument] = useState<any>(null),
    [content, setContent] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [loaded, setLoaded] = useState(false),
    [limited, setLimited] = useState(false),
    [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setDocument(null);
    setEntries([]);
    setLoaded(false);
    setLoading(true);
    setError('');
    const load = async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const data = await api(
            base(server) + '/files/tree' + (path ? '?' + new URLSearchParams({ path }) : ''),
          );
          if (active) {
            setEntries(data.entries);
            setLimited(!!data.limited);
            setLoaded(true);
            setError('');
            setLoading(false);
          }
          return;
        } catch (e: any) {
          if (!active) return;
          if ([429, 503].includes(e.status) && attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
            if (!active) return;
            continue;
          }
          setError(e.message || 'Files could not be loaded. Please try again.');
          setLoading(false);
          return;
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [server.id, path, server.operation?.id, reload]);
  const openRequest = useRef(0);
  const locked = busy || loading || !loaded || server.state !== 'offline' || !!server.operation;
  const bytes = document ? new TextEncoder().encode(content).byteLength : 0;
  const dirty = !!document && (document.revision === null || content !== document.content);
  let validation = '';
  if (bytes > 256 * 1024) validation = 'This file exceeds the 256 KiB editing limit.';
  else if (document && /\.(json|mcmeta)$/i.test(document.path)) {
    try {
      JSON.parse(content);
    } catch (error) {
      validation = (error as Error).message;
    }
  }
  function discardDraft() {
    return !dirty || window.confirm('Discard your unsaved changes?');
  }
  function browse(next: string) {
    if (next === path || !discardDraft()) return;
    openRequest.current++;
    setPath(next);
  }
  function closeEditor() {
    if (discardDraft()) setDocument(null);
  }
  function saveDocument() {
    if (locked || !dirty || validation || document?.readonly) return;
    void operate('file.write', {
      path: document.path,
      content,
      expected: document.revision,
    });
  }
  const operate = (action: string, data: any) =>
    perform(async () => {
      await api(base(server) + '/files/operate', 'POST', { action, ...data });
      setDocument(null);
    }, 'Change queued. A recovery checkpoint is saved first.');
  const open = async (entry: any) => {
    if (entry.directory) {
      browse(entry.path);
      return;
    }
    if (entry.control) {
      navigate(entry.control === 'options' ? 'settings' : entry.control);
      return;
    }
    const request = ++openRequest.current;
    try {
      const doc = await api(
        base(server) + '/files/document?' + new URLSearchParams({ path: entry.path }),
      );
      if (request !== openRequest.current) return;
      setDocument(doc);
      setContent(doc.content);
      setError('');
    } catch (e) {
      if (request === openRequest.current) setError((e as Error).message);
    }
  };
  return (
    <section className="panel" aria-busy={loading}>
      <p className="eyebrow">A PLACE FOR EVERY FILE</p>
      <h2>Files</h2>
      <p>
        Browse your game files and edit configuration. Executables, platform launch files and
        authentication keys stay protected. World archives are managed in Worlds.
      </p>
      {error && (
        <div className="notice error" role="alert">
          <span>{error}</span>
          <button
            className="text-button"
            onClick={() => setReload((value) => value + 1)}
            disabled={loading}
          >
            <RefreshCw size={15} />
            Retry
          </button>
        </div>
      )}
      <nav className="file-breadcrumbs" aria-label="File location">
        <button className="text-button" onClick={() => browse('')}>
          Home
        </button>
        {path
          .split('/')
          .filter(Boolean)
          .map((name, i, parts) => (
            <button
              className="text-button"
              key={i}
              onClick={() => browse(parts.slice(0, i + 1).join('/'))}
            >
              / {name}
            </button>
          ))}
      </nav>
      {server.state !== 'offline' && (
        <div className="notice">Stop the server before editing, renaming or deleting files.</div>
      )}
      <div className="row-actions file-actions">
        <button
          className="button outline"
          disabled={locked || !!document}
          onClick={() => {
            const name = prompt(
              'Configuration path to create:',
              (path ? path + '/' : 'config/') + 'settings.yml',
            );
            if (name) {
              openRequest.current++;
              setDocument({ path: name, content: '', revision: null, readonly: false });
              setContent('');
            }
          }}
        >
          New text file
        </button>
        <button
          className="button outline"
          disabled={locked || !!document}
          onClick={() => {
            const name = prompt(
              'New configuration folder:',
              (path ? path + '/' : 'config/') + 'new-folder',
            );
            if (name) operate('folder.create', { path: name });
          }}
        >
          New folder
        </button>
      </div>
      {loading ? (
        <p className="files-loading" role="status">
          <LoaderCircle size={18} className="spin" />
          Loading this folder…
        </p>
      ) : !loaded ? (
        <p>Files have not loaded yet. Use Retry to request the folder again.</p>
      ) : document ? (
        <div className="file-editor">
          <div className="config-editor-heading">
            <CodeXml size={20} aria-hidden="true" />
            <h3>{document.path}</h3>
            {dirty && <span>Unsaved</span>}
          </div>
          <Suspense fallback={<p role="status">Loading editor…</p>}>
            <FileEditor
              key={document.path}
              path={document.path}
              initialValue={document.content}
              readOnly={locked || document.readonly}
              onChange={setContent}
              onSave={saveDocument}
            />
          </Suspense>
          <div className="config-editor-status">
            <span>{(bytes / 1024).toFixed(1)} / 256 KiB</span>
            <span>Ctrl or ⌘ + F to find · Ctrl or ⌘ + S to save</span>
          </div>
          {validation && <p className="notice error" role="alert">{validation}</p>}
          <div className="row-actions">
            <button className="button" disabled={locked || !dirty || !!validation || document.readonly} onClick={saveDocument}>
              <Save size={16} aria-hidden="true" /> Back up & save
            </button>
            <button className="text-button" onClick={closeEditor}>
              <X size={15} aria-hidden="true" /> Close editor
            </button>
            <button
              className="text-button"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([content], { type: 'text/plain;charset=utf-8' }),
                );
                const a = documentGlobal().createElement('a');
                a.href = url;
                a.download = document.path.split('/').pop();
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              Download text
            </button>
          </div>
        </div>
      ) : (
        <div className="file-list">
          {entries.length ? (
            entries.map((entry) => (
              <div className="catalog-row" key={entry.path}>
                <button
                  className="file-name"
                  disabled={!entry.directory && !entry.editable && !entry.control}
                  title={
                    !entry.directory && !entry.editable && !entry.control
                      ? 'This file is protected, binary, or too large for the editor'
                      : undefined
                  }
                  onClick={() => open(entry)}
                >
                  {entry.directory ? <Folder size={19} /> : <FileText size={18} />}
                  <span className="sr-only">{entry.directory ? 'Directory' : 'File'}</span>
                  <strong>{entry.name}</strong>
                  {!entry.directory && !entry.editable && !entry.control && (
                    <LockKeyhole size={14} aria-label="Managed file" />
                  )}
                </button>
                <small>{entry.size === null ? '' : (entry.size / 1024).toFixed(1) + ' KiB'}</small>
                <div className="row-actions">
                  {entry.editable && (
                    <button
                      className="text-button"
                      disabled={locked}
                      onClick={() => {
                        const destination = prompt('New configuration path:', entry.path);
                        if (destination && destination !== entry.path)
                          operate('file.rename', { path: entry.path, destination });
                      }}
                    >
                      Rename
                    </button>
                  )}
                  {(entry.editable ||
                    (entry.directory &&
                      /^(config|defaultconfigs|plugins)\/.+/.test(entry.path))) && (
                    <button
                      className="text-button danger"
                      disabled={locked}
                      onClick={() => {
                        if (
                          prompt(
                            'Type the path to delete. A checkpoint will be saved:',
                            entry.path,
                          ) === entry.path
                        )
                          operate(entry.directory ? 'folder.delete' : 'file.delete', {
                            path: entry.path,
                          });
                      }}
                    >
                      <Trash2 size={15} />
                      Delete
                    </button>
                  )}
                </div>
              </div>
            ))
          ) : (
            <p>This folder has no visible game files.</p>
          )}
        </div>
      )}
      {loaded && limited && <p className="muted">Showing up to 500 entries in this folder.</p>}
    </section>
  );
}
function documentGlobal() {
  return window.document;
}
export function WorldsPage({
  server,
  api,
  perform,
  busy,
  navigate,
}: Props & { navigate: (tab: string) => void }) {
  const [worlds, setWorlds] = useState<any[]>([]),
    [seed, setSeed] = useState(''),
    [type, setType] = useState('normal'),
    [structures, setStructures] = useState(true),
    [hardcore, setHardcore] = useState(false),
    [generator, setGenerator] = useState('{}'),
    [confirm, setConfirm] = useState(''),
    [error, setError] = useState('');
  useEffect(() => {
    api(base(server) + '/worlds')
      .then((v) => setWorlds(v.worlds))
      .catch((e) => setError(e.message));
  }, [server.id, server.operation?.id]);
  const native = server.runtime.edition === 'bedrock',
    locked = busy || server.state !== 'offline' || !!server.operation;
  return (
    <>
      <section className="panel">
        <p className="eyebrow">YOUR LANDSCAPE</p>
        <h2>Worlds</h2>
        <p>
          Your active worlds and dimensions. Changes use a complete recovery checkpoint and the
          shared workload queue.
        </p>
        {error && <div className="notice error">{error}</div>}
        {worlds.length ? (
          worlds.map((world) => (
            <div className="catalog-row" key={world.path}>
              <div>
                <strong>{world.name}</strong>
                <small>
                  {world.path} · {world.edition === 'bedrock' ? 'Bedrock' : 'Java'} world
                </small>
              </div>
              <button className="text-button" onClick={() => navigate('files')}>
                Browse files
              </button>
            </div>
          ))
        ) : (
          <p>No generated world is present yet. Start the server or generate a new world below.</p>
        )}
        <button className="text-button" onClick={() => navigate('backups')}>
          <Download size={16} />
          Backups and existing world exports
        </button>
      </section>
      <section className="panel">
        <h2>Generate a new world</h2>
        <p>
          This replaces the current world and its dimensions. Installed software/content stays in
          place. Restore the checkpoint to recover the previous world.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            perform(async () => {
              const settings = JSON.parse(generator);
              await api(base(server) + '/worlds/generate', 'POST', {
                confirmName: confirm,
                seed,
                type,
                structures,
                hardcore,
                generator: settings,
              });
            }, 'World generation queued. Start the server after it finishes.');
          }}
        >
          <div className="property-grid">
            <label>
              World seed
              <input
                value={seed}
                onChange={(e) => setSeed(e.target.value)}
                maxLength={64}
                placeholder="Leave empty for a random seed"
              />
            </label>
            <label>
              World type
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="normal">Normal</option>
                {!native && (
                  <>
                    <option value="flat">Superflat</option>
                    <option value="large_biomes">Large biomes</option>
                    <option value="amplified">Amplified</option>
                    <option value="single_biome_surface">Single biome</option>
                  </>
                )}
              </select>
            </label>
          </div>
          {!native && (
            <>
              <div className="property-grid">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={structures}
                    onChange={(e) => setStructures(e.target.checked)}
                  />
                  <span>Generate structures</span>
                </label>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={hardcore}
                    onChange={(e) => setHardcore(e.target.checked)}
                  />
                  <span>Hardcore</span>
                </label>
              </div>
              <label>
                Generator settings · JSON
                <textarea
                  value={generator}
                  onChange={(e) => setGenerator(e.target.value)}
                  spellCheck={false}
                />
              </label>
            </>
          )}
          <label>
            Type “{server.name}” to replace this world
            <input
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
            />
          </label>
          <button className="button" disabled={locked || confirm !== server.name}>
            Back up & regenerate
          </button>
        </form>
        {server.state !== 'offline' && <p>Stop the server to regenerate a world.</p>}
      </section>
    </>
  );
}

export function PlayersPage({ server, api, perform, busy }: Props) {
  const [data, setData] = useState<any>({ lists: {} }),
    [list, setList] = useState('whitelist'),
    [name, setName] = useState(''),
    [xuid, setXuid] = useState(''),
    [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [loaded, setLoaded] = useState(false);
  const native = server.runtime.edition === 'bedrock';
  const tabs = [
    {
      id: 'whitelist',
      label: native ? 'Allowlist' : 'Whitelist',
      icon: Users,
      title: native ? 'Approve your players' : 'Who can join?',
      description:
        'Add approved players here. The list takes effect when the ' +
        (native ? 'allowlist' : 'whitelist') +
        ' is enabled in World settings.',
      button: native ? 'Add to allowlist' : 'Add to whitelist',
      file: native ? 'allowlist.json' : 'whitelist.json',
      empty: 'No approved players yet.',
    },
    {
      id: 'operators',
      label: 'Operators',
      icon: ShieldCheck,
      title: 'Trusted to run your world',
      description:
        'Operators can use powerful game commands. Give this access only to people you trust.',
      button: 'Make operator',
      file: native ? 'permissions.json' : 'ops.json',
      empty: 'No operators saved yet.',
    },
    ...(!native
      ? [
          {
            id: 'banned-players',
            label: 'Banned players',
            icon: UserX,
            title: 'Manage player bans',
            description:
              'Block a Minecraft account from joining your server. Remove its ban to let it return.',
            button: 'Ban player',
            file: 'banned-players.json',
            empty: 'No players are banned.',
          },
          {
            id: 'banned-ips',
            label: 'Banned IPs',
            icon: Globe,
            title: 'Manage address bans',
            description:
              'Block connections from an IPv4 or IPv6 address. A shared address can belong to several players.',
            button: 'Ban IP address',
            file: 'banned-ips.json',
            empty: 'No IP addresses are banned.',
          },
        ]
      : []),
    {
      id: 'kick',
      label: 'Kick a player',
      icon: LogOut,
      title: 'End a player’s current session',
      description:
        'Kicking disconnects a player who is online. It does not prevent them from joining again.',
      button: 'Kick player',
      file: '',
      empty: '',
    },
  ];
  const selected = tabs.find((tab) => tab.id === list) || tabs[0],
    Icon = selected.icon;
  const records = Array.isArray(data.lists[selected.file]) ? data.lists[selected.file] : [];
  const online = server.players === undefined ? data.onlineCount : server.players;
  const locked =
    busy || !!server.operation || !['offline', 'running'].includes(server.state) || !loaded;
  const load = async () => {
    setLoading(true);
    try {
      const result = await api(base(server) + '/players');
      setData(result);
      setLoaded(true);
      setError('');
    } catch (e: any) {
      setError(e.message || 'Player records could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    const poll = setInterval(() => {
      void load();
    }, 15000);
    return () => clearInterval(poll);
  }, [server.id, server.state, server.operation?.id]);
  useEffect(() => {
    if (native && list.startsWith('banned')) setList('whitelist');
  }, [native, list]);
  const choose = (value: string) => {
    setList(value);
    setName('');
    setReason('');
    setXuid('');
  };
  const change = (action: string, record?: any) =>
    perform(
      async () => {
        await api(base(server) + '/players', 'POST', {
          list: selected.id,
          action,
          name: record?.name || record?.ip || record?.xuid || name,
          ...(record?.uuid ? { uuid: record.uuid } : {}),
          ...(record?.xuid || xuid ? { xuid: record?.xuid || xuid } : {}),
          reason,
        });
        setName('');
        setReason('');
        await load();
      },
      server.state === 'running'
        ? 'Player command queued.'
        : 'Player list update queued with a recovery checkpoint.',
    );
  return (
    <section className="panel players-panel">
      <div className="players-heading">
        <div>
          <p className="eyebrow">PEOPLE IN YOUR WORLD</p>
          <h2>Players</h2>
          <p>Manage access, trusted operators and moderation.</p>
        </div>
        <div className="players-live-count">
          <Users size={21} />
          <div>
            <strong>
              {online === null || online === undefined ? '—' : online}
              <small> / {Number(server.settings?.['max-players']) || 6}</small>
            </strong>
            <span>
              {online === null || online === undefined
                ? 'Online count unavailable'
                : 'players online'}
            </span>
          </div>
        </div>
      </div>
      <div className="players-tabs" role="tablist" aria-label="Player controls">
        {tabs.map((tab) => {
          const TabIcon = tab.icon;
          return (
            <button
              key={tab.id}
              id={'player-tab-' + tab.id}
              type="button"
              role="tab"
              aria-selected={selected.id === tab.id}
              aria-controls="player-control-panel"
              tabIndex={selected.id === tab.id ? 0 : -1}
              onKeyDown={(e) => {
                if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                  e.preventDefault();
                  const i = tabs.findIndex((v) => v.id === selected.id),
                    next =
                      e.key === 'Home'
                        ? 0
                        : e.key === 'End'
                          ? tabs.length - 1
                          : (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
                  choose(tabs[next].id);
                  documentGlobal()
                    .getElementById('player-tab-' + tabs[next].id)
                    ?.focus();
                }
              }}
              onClick={() => choose(tab.id)}
            >
              <TabIcon size={17} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
      {error && (
        <div className="notice error" role="alert">
          <span>{error}</span>
          <button className="text-button" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={15} />
            Retry
          </button>
        </div>
      )}
      <div
        className="players-workspace"
        id="player-control-panel"
        role="tabpanel"
        aria-labelledby={'player-tab-' + selected.id}
      >
        <div className="players-action">
          <div className="players-section-title">
            <Icon size={22} />
            <h3>{selected.title}</h3>
          </div>
          <p>{selected.description}</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change('add');
            }}
          >
            <label htmlFor="player-name">
              {selected.id === 'banned-ips'
                ? 'IP address'
                : native
                  ? 'Bedrock player name'
                  : 'Java username'}
            </label>
            <input
              id="player-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                selected.id === 'banned-ips'
                  ? 'e.g. 203.0.113.10'
                  : native
                    ? 'Xbox gamertag'
                    : 'e.g. Steve'
              }
              required
              maxLength={selected.id === 'banned-ips' ? 45 : native ? 32 : 16}
              pattern={!native && selected.id !== 'banned-ips' ? '[A-Za-z0-9_]{1,16}' : undefined}
            />
            {native && selected.id === 'operators' && (
              <label>
                Xbox XUID
                <input
                  value={xuid}
                  onChange={(e) => setXuid(e.target.value)}
                  placeholder="10–20 digit Xbox identifier"
                  inputMode="numeric"
                  pattern="[0-9]{10,20}"
                  required={server.state === 'offline'}
                />
                <small>Required when changing operators while the server is offline.</small>
              </label>
            )}
            {(selected.id.startsWith('banned') || selected.id === 'kick') && (
              <label>
                Reason <span className="field-optional">optional</span>
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={
                    selected.id === 'kick'
                      ? 'Why is this player being disconnected?'
                      : 'Why is this ban being added?'
                  }
                  maxLength={120}
                />
              </label>
            )}
            <button
              className={
                'button ' +
                (selected.id.startsWith('banned') || selected.id === 'kick'
                  ? 'moderation-button'
                  : '')
              }
              disabled={locked || loading || (selected.id === 'kick' && server.state !== 'running')}
            >
              <Icon size={17} />
              {selected.button}
            </button>
          </form>
          <p className="players-action-note">
            {selected.id === 'kick' && server.state !== 'running'
              ? 'Start the server before kicking a player.'
              : server.state === 'running'
                ? 'Changes are sent to the running server.'
                : 'Offline list changes include a recovery checkpoint.'}
          </p>
          {server.runtime.software === 'crossplay' && (
            <p className="players-action-note">
              Use Java usernames to add players. Add Floodgate identities through Live console.
            </p>
          )}
        </div>
        {selected.id !== 'kick' ? (
          <div className="players-saved">
            <div className="players-saved-heading">
              <h3>
                {selected.label}
                <span>{loaded ? records.length : '—'}</span>
              </h3>
              <button
                type="button"
                className="icon-button"
                aria-label="Refresh player records"
                title="Refresh player records"
                disabled={loading}
                onClick={() => void load()}
              >
                <RefreshCw size={16} className={loading ? 'spin' : ''} />
              </button>
            </div>
            <p className="players-list-hint">Saved records; players listed here may be offline.</p>
            {loading && !loaded ? (
              <p className="files-loading" role="status">
                <LoaderCircle size={17} className="spin" />
                Loading player records…
              </p>
            ) : !loaded ? (
              <p>Records are unavailable. Use Retry to load them.</p>
            ) : data.lists[selected.file] === null ? (
              <div className="notice error">
                This saved list is invalid. Review its game configuration before changing it.
              </div>
            ) : records.length ? (
              <div className="players-records">
                {records.map((record: any, i: number) => (
                  <div className="player-record" key={record.uuid || record.xuid || record.ip || i}>
                    <span className="player-record-icon">
                      <Icon size={18} />
                    </span>
                    <div className="player-record-details">
                      <strong>{record.name || record.ip || 'Xbox account'}</strong>
                      {record.reason && <small>{record.reason}</small>}
                      <code>{record.uuid || record.xuid || ''}</code>
                    </div>
                    <button
                      type="button"
                      className="text-button danger"
                      title={
                        native && selected.id === 'operators' && server.state !== 'offline'
                          ? 'Stop the server to remove a saved XUID operator'
                          : undefined
                      }
                      disabled={
                        locked ||
                        loading ||
                        (native && selected.id === 'operators' && server.state !== 'offline')
                      }
                      onClick={() => void change('remove', record)}
                    >
                      <Trash2 size={15} />
                      {selected.id.startsWith('banned') ? 'Unban' : 'Remove'}
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="players-empty">
                <Icon size={28} strokeWidth={1.5} />
                <strong>{selected.empty}</strong>
                <p>
                  {selected.id.startsWith('banned')
                    ? 'Any new bans will appear here.'
                    : 'Use the form to add someone to this list.'}
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className="players-saved kick-guide">
            <LogOut size={30} strokeWidth={1.5} />
            <h3>A kick is temporary</h3>
            <p>
              The player can reconnect immediately. Use a ban if you want to block future
              connections.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
