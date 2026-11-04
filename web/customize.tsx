import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Package,
  Download,
  RotateCcw,
  Search,
  FileText,
  Check,
  Power,
  Trash2,
} from 'lucide-react';
type Server = {
  id: string;
  name: string;
  state: string;
  runtime: { software: string; version: string; build: string; edition: string };
  operation: any;
};
type Props = {
  server: Server;
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  perform: (task: () => Promise<unknown>, message?: string) => Promise<void>;
  busy: boolean;
};
const base = (server: Server) => '/v1/servers/' + server.id;
export function SoftwarePage({ server, api, perform, busy }: Props) {
  const [options, setOptions] = useState<any[]>([]),
    [selected, setSelected] = useState(server.runtime.software),
    [versions, setVersions] = useState<string[]>([]),
    [version, setVersion] = useState(server.runtime.version),
    [builds, setBuilds] = useState<any[]>([]),
    [build, setBuild] = useState(server.runtime.build),
    [snapshots, setSnapshots] = useState(false),
    [query, setQuery] = useState(''),
    [name, setName] = useState(''),
    [eula, setEula] = useState(false),
    [policy, setPolicy] = useState('fresh'),
    [history, setHistory] = useState<any[]>([]),
    [loadingVersions, setLoadingVersions] = useState(false),
    [loadingBuilds, setLoadingBuilds] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    api('/v1/catalog/software')
      .then((v) => setOptions(v.software))
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    let active = true;
    setLoadingVersions(true);
    setVersion('');
    setBuild('');
    setVersions([]);
    setBuilds([]);
    setError('');
    api('/v1/catalog/' + selected + '/versions?snapshots=' + snapshots)
      .then((v) => {
        if (active) {
          setVersions(v.versions);
          setVersion(
            v.versions.includes(server.runtime.version)
              ? server.runtime.version
              : v.versions[0] || '',
          );
        }
      })
      .catch((e) => active && setError(e.message))
      .finally(() => active && setLoadingVersions(false));
    return () => {
      active = false;
    };
  }, [selected, snapshots]);
  useEffect(() => {
    if (!version) return;
    let active = true;
    setLoadingBuilds(true);
    setBuild('');
    setBuilds([]);
    api('/v1/catalog/' + selected + '/' + encodeURIComponent(version) + '/builds')
      .then((v) => {
        if (active) {
          setBuilds(v.builds);
          setBuild(
            v.builds.find((b: any) => b.id === server.runtime.build)?.id ||
              v.builds.find((b: any) => b.stable !== false)?.id ||
              v.builds[0]?.id ||
              '',
          );
        }
      })
      .catch((e) => active && setError(e.message))
      .finally(() => active && setLoadingBuilds(false));
    return () => {
      active = false;
    };
  }, [selected, version]);
  useEffect(() => {
    api(base(server) + '/software')
      .then((v) => setHistory(v.checkpoints))
      .catch((e) => setError(e.message));
  }, [server.operation?.id, server.state]);
  const locked = busy || server.state !== 'offline' || !!server.operation;
  const loading = loadingVersions || loadingBuilds;
  return (
    <>
      <section className="panel">
        <p className="eyebrow">YOUR SERVER, YOUR CHOICE</p>
        <h2>Software & editions</h2>
        <p>
          Choose the server software first. Its Minecraft version and loader determine which plugins
          and mods can run.
        </p>
        <div className="current-runtime">
          <Package size={19} />
          <div>
            <strong>
              {options.find((v) => v.id === server.runtime.software)?.name ||
                server.runtime.software}{' '}
              · {server.runtime.version}
            </strong>
            <span>
              Installed build {server.runtime.build} ·{' '}
              {server.runtime.edition === 'bedrock' ? 'Bedrock Edition' : 'Java Edition'}
            </span>
          </div>
        </div>
        {error && <div className="notice error">{error}</div>}
        <div className="software-grid">
          {options.map((option) => (
            <button
              key={option.id}
              className={'software-choice ' + (selected === option.id ? 'selected' : '')}
              onClick={() => setSelected(option.id)}
            >
              <span>
                {option.name}
                {selected === option.id && <Check size={16} />}
              </span>
              <small>{option.description}</small>
            </button>
          ))}
        </div>
        <div className="property-grid version-fields">
          <label>
            Find a Minecraft version
            <input
              type="search"
              placeholder="e.g. 1.21.1"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={snapshots}
              onChange={(e) => setSnapshots(e.target.checked)}
            />
            <span>Include snapshots and previews</span>
          </label>
          <label>
            Minecraft version
            <select value={version} onChange={(e) => setVersion(e.target.value)} disabled={loading}>
              {versions
                .filter((v) => v.includes(query) || v === version)
                .map((v) => (
                  <option key={v}>{v}</option>
                ))}
            </select>
          </label>
          <label>
            Build / loader version
            <select value={build} onChange={(e) => setBuild(e.target.value)} disabled={loading}>
              {builds.map((v) => (
                <option value={v.id} key={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="change-review">
          <h3>Review this change</h3>
          <p>
            We save an encrypted recovery checkpoint before changing files. Software changes remove
            installed mods/plugins and their configuration folders; install compatible releases
            again afterwards.
          </p>
          <label>
            World files
            <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
              <option value="fresh">Create a fresh world after backing up this one</option>
              <option
                value="keep"
                disabled={(selected === 'bedrock') !== (server.runtime.edition === 'bedrock')}
              >
                Keep the current world (check version and mod compatibility)
              </option>
            </select>
          </label>
          {policy === 'keep' && (
            <p className="warning-copy">
              Downgrading or removing world-generation mods can damage a world. Use the recovery
              checkpoint if the world fails to load.
            </p>
          )}
          <label>
            Type “{server.name}” to confirm
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={eula} onChange={(e) => setEula(e.target.checked)} />
            <span>
              I accept the{' '}
              <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
                Minecraft EULA
              </a>{' '}
              for this installation.
            </span>
          </label>
          <button
            className="button"
            disabled={locked || loading || !build || name !== server.name || !eula}
            onClick={() =>
              perform(
                () =>
                  api(base(server) + '/software', 'POST', {
                    software: selected,
                    version,
                    build,
                    worldPolicy: policy,
                    confirmName: name,
                    acceptEula: true,
                  }),
                'Software change queued. Follow progress in your console.',
              )
            }
          >
            <Download size={16} /> Back up & install
          </button>
          {server.state !== 'offline' && <p>Stop your server to change its software.</p>}
        </div>
      </section>
      <section className="panel">
        <h2>Recovery checkpoints</h2>
        <p>
          Restore the complete server files and previous software after a change. A new checkpoint
          is saved before restoring.
        </p>
        {history.length ? (
          history.map((v) => (
            <div className="catalog-row" key={v.operation_id}>
              <div>
                <strong>
                  {(typeof v.runtime === 'string' ? JSON.parse(v.runtime) : v.runtime).label}
                </strong>
                <small>{new Date(v.created_at).toLocaleString()}</small>
              </div>
              <button
                className="text-button"
                disabled={locked}
                onClick={() => {
                  if (prompt('Restore this checkpoint? Type your world name:') === server.name)
                    perform(
                      () =>
                        api(base(server) + '/software/rollback', 'POST', {
                          checkpointId: v.operation_id,
                          confirmName: server.name,
                        }),
                      'Recovery queued.',
                    );
                }}
              >
                <RotateCcw size={14} />
                Restore
              </button>
            </div>
          ))
        ) : (
          <p>Checkpoints appear after your first software or content change.</p>
        )}
      </section>
    </>
  );
}
export function ContentPage({ server, api, perform, busy }: Props) {
  const [query, setQuery] = useState(''),
    [hits, setHits] = useState<any[]>([]),
    [installed, setInstalled] = useState<any[]>([]),
    [project, setProject] = useState<any>(null),
    [versions, setVersions] = useState<any[]>([]),
    [version, setVersion] = useState(''),
    [plan, setPlan] = useState<any>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false);
  const load = () => api(base(server) + '/software').then((v) => setInstalled(v.installed));
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [server.operation?.id, server.state]);
  const search = async () => {
    setLoading(true);
    setError('');
    try {
      setHits((await api(base(server) + '/addons/search?q=' + encodeURIComponent(query))).hits);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const select = async (p: any) => {
    setProject(p);
    setPlan(null);
    setError('');
    try {
      const v = (await api(base(server) + '/addons/' + p.id + '/versions')).versions;
      setVersions(v);
      setVersion(v.find((v: any) => v.type === 'release')?.id || v[0]?.id || '');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const locked = busy || server.state !== 'offline' || !!server.operation,
    kind = ['crossplay', 'paper', 'purpur'].includes(server.runtime.software) ? 'Plugins' : 'Mods';
  return (
    <>
      <section className="panel">
        <p className="eyebrow">BUILD ON YOUR WORLD</p>
        <h2>{kind}</h2>
        <p>
          Modrinth releases compatible with {server.runtime.software} {server.runtime.version}.
          Required dependencies are checked before installation.
        </p>
        {['vanilla', 'bedrock'].includes(server.runtime.software) ? (
          <div className="notice">
            {server.runtime.software === 'vanilla'
              ? 'Choose Fabric, Forge or NeoForge for mods, or Paper/Purpur for plugins.'
              : 'Native Bedrock uses behaviour and resource packs. Java mods and plugins cannot run on it.'}
          </div>
        ) : (
          <form
            className="catalog-search"
            onSubmit={(e) => {
              e.preventDefault();
              search();
            }}
          >
            <input
              type="search"
              aria-label="Search mods or plugins"
              placeholder={
                kind === 'Plugins' ? 'Search plugins, e.g. LuckPerms' : 'Search mods, e.g. Lithium'
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button className="button" disabled={loading}>
              <Search size={16} />
              {loading ? 'Searching…' : 'Search'}
            </button>
          </form>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="catalog-results">
          {hits.map((item) => (
            <article key={item.id}>
              <div>
                <h3>{item.title}</h3>
                <small>
                  by {item.author} · {Number(item.downloads).toLocaleString()} downloads
                </small>
                <p>{item.description}</p>
              </div>
              <button className="text-button" onClick={() => select(item)}>
                View releases <ArrowUpRight size={14} />
              </button>
            </article>
          ))}
        </div>
        {project && (
          <div className="install-preview">
            <h3>{project.title}</h3>
            <label>
              Compatible release
              <select
                value={version}
                onChange={(e) => {
                  setVersion(e.target.value);
                  setPlan(null);
                }}
              >
                {versions.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.name} · {v.type}
                  </option>
                ))}
              </select>
            </label>
            {!versions.length ? (
              <p>No compatible server releases are available.</p>
            ) : (
              <button
                className="button outline"
                disabled={busy || !version}
                onClick={() =>
                  perform(
                    async () =>
                      setPlan(
                        await api(base(server) + '/addons/plan', 'POST', { versionId: version }),
                      ),
                    'Compatibility checked.',
                  )
                }
              >
                Review dependencies
              </button>
            )}
            {plan && (
              <>
                <div className="dependency-list">
                  {plan.packages.map((p: any) => (
                    <div key={p.projectId}>
                      <Check size={14} />
                      <span>
                        {p.name}
                        <small>
                          {p.version}
                          {p.clientRequired ? ' · required on clients too' : ''}
                        </small>
                      </span>
                    </div>
                  ))}
                </div>
                {plan.clientRequired && (
                  <div className="notice">
                    Players need matching client mods to join this server.
                  </div>
                )}
                {plan.warnings.map((message: string, i: number) => (
                  <p key={i}>{message}</p>
                ))}
                <button
                  className="button"
                  disabled={locked}
                  onClick={() =>
                    perform(async () => {
                      await api(base(server) + '/addons/install', 'POST', { planId: plan.id });
                      setPlan(null);
                    }, 'Content installation queued.')
                  }
                >
                  <Download size={15} />
                  Back up & install {plan.packages.length} file
                  {plan.packages.length === 1 ? '' : 's'}
                </button>
              </>
            )}
          </div>
        )}
      </section>
      <section className="panel">
        <h2>Installed content</h2>
        <p>
          Stop the server to enable, disable, update or remove a project. Configuration files remain
          when its JAR is removed.
        </p>
        {installed.length ? (
          installed.map((addon) => (
            <div className="catalog-row" key={addon.projectId}>
              <div>
                <strong>{addon.name}</strong>
                <small>
                  {addon.version} · {addon.enabled ? 'Enabled' : 'Disabled'} · Modrinth
                </small>
              </div>
              <div className="row-actions">
                <button
                  className="text-button"
                  disabled={locked}
                  onClick={() =>
                    perform(
                      () =>
                        api(base(server) + '/addons/manage', 'POST', {
                          projectId: addon.projectId,
                          action: addon.enabled ? 'disable' : 'enable',
                        }),
                      'Content change queued.',
                    )
                  }
                >
                  <Power size={14} />
                  {addon.enabled ? 'Disable' : 'Enable'}
                </button>
                <button
                  className="text-button danger"
                  disabled={locked}
                  onClick={() => {
                    if (confirm('Remove ' + addon.name + '? A recovery checkpoint will be saved.'))
                      perform(
                        () =>
                          api(base(server) + '/addons/manage', 'POST', {
                            projectId: addon.projectId,
                            action: 'remove',
                          }),
                        'Removal queued.',
                      );
                  }}
                >
                  <Trash2 size={14} />
                  Remove
                </button>
              </div>
            </div>
          ))
        ) : (
          <p>
            No catalog projects installed yet. Managed crossplay components are part of the software
            profile.
          </p>
        )}
      </section>
    </>
  );
}
export function ModpacksPage({ server, api, perform, busy }: Props) {
  const [query, setQuery] = useState(''),
    [hits, setHits] = useState<any[]>([]),
    [project, setProject] = useState<any>(null),
    [releases, setReleases] = useState<any[]>([]),
    [version, setVersion] = useState(''),
    [plan, setPlan] = useState<any>(null),
    [name, setName] = useState(''),
    [eula, setEula] = useState(false),
    [error, setError] = useState('');
  const locked = busy || server.state !== 'offline' || !!server.operation;
  return (
    <section className="panel">
      <p className="eyebrow">A DIFFERENT ADVENTURE</p>
      <h2>Modpacks</h2>
      <p>
        Install a Modrinth pack with its Minecraft version, loader and server-side files. Packs
        start with a fresh world after a recovery checkpoint.
      </p>
      <div className="notice">
        This plan has a 1536 MiB Java heap and 2 GiB disk. Choose small packs; a catalog listing
        does not mean a large pack will fit.
      </div>
      <form
        className="catalog-search"
        onSubmit={(e) => {
          e.preventDefault();
          perform(
            async () =>
              setHits(
                (await api(base(server) + '/modpacks/search?q=' + encodeURIComponent(query))).hits,
              ),
            'Search complete.',
          );
        }}
      >
        <input
          type="search"
          placeholder="Search Modrinth modpacks"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="button" disabled={busy}>
          <Search size={16} />
          Search
        </button>
      </form>
      {error && <div className="notice error">{error}</div>}
      <div className="catalog-results">
        {hits.map((item) => (
          <article key={item.id}>
            <div>
              <h3>{item.title}</h3>
              <small>by {item.author}</small>
              <p>{item.description}</p>
            </div>
            <button
              className="text-button"
              onClick={() =>
                perform(async () => {
                  setProject(item);
                  setPlan(null);
                  const data = await api(base(server) + '/modpacks/' + item.id + '/versions');
                  setReleases(data.versions);
                  setVersion(data.versions[0]?.id || '');
                }, 'Releases loaded.')
              }
            >
              View releases <ArrowUpRight size={14} />
            </button>
          </article>
        ))}
      </div>
      {project && (
        <div className="install-preview">
          <h3>{project.title}</h3>
          <label>
            Pack release
            <select
              value={version}
              onChange={(e) => {
                setVersion(e.target.value);
                setPlan(null);
              }}
            >
              {releases.map((v) => (
                <option value={v.id} key={v.id}>
                  {v.name} · {v.gameVersions.join(', ')}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button outline"
            disabled={busy || !version}
            onClick={() =>
              perform(
                async () =>
                  setPlan(
                    await api(base(server) + '/modpacks/plan', 'POST', { versionId: version }),
                  ),
                'Pack compatibility checked.',
              )
            }
          >
            Review installation
          </button>
          {plan && (
            <>
              <p>
                <strong>
                  {plan.runtime.label} {plan.runtime.version}
                </strong>{' '}
                · loader {plan.runtime.build}
              </p>
              <p>
                {plan.pack.serverFiles} server files · {plan.pack.skippedClientFiles}{' '}
                client/optional files excluded.
              </p>
              {plan.warnings.map((v: string) => (
                <p key={v}>{v}</p>
              ))}
              <a
                className="text-button"
                href={plan.pack.clientUrl}
                target="_blank"
                rel="noreferrer"
              >
                Matching client pack <ArrowUpRight size={14} />
              </a>
              <label>
                Type “{server.name}” to confirm a fresh world
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={eula} onChange={(e) => setEula(e.target.checked)} />
                <span>
                  I accept the{' '}
                  <a href="https://www.minecraft.net/eula" target="_blank" rel="noreferrer">
                    Minecraft EULA
                  </a>
                  .
                </span>
              </label>
              <button
                className="button"
                disabled={locked || name !== server.name || !eula}
                onClick={() =>
                  perform(
                    () =>
                      api(base(server) + '/modpacks/install', 'POST', {
                        planId: plan.id,
                        confirmName: name,
                        acceptEula: true,
                      }),
                    'Modpack installation queued.',
                  )
                }
              >
                <Download size={15} />
                Back up & install pack
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
export function FilesPage({ server, api, perform, busy }: Props) {
  const [files, setFiles] = useState<any[]>([]),
    [path, setPath] = useState(''),
    [content, setContent] = useState(''),
    [original, setOriginal] = useState('');
  useEffect(() => {
    perform(
      async () => setFiles((await api(base(server) + '/files')).files),
      'Configuration files loaded.',
    );
  }, [server.id, server.operation?.id]);
  const open = (name: string) =>
    perform(async () => {
      if (content !== original && !confirm('Discard your unsaved changes?')) return;
      const value = await api(base(server) + '/files?' + new URLSearchParams({ path: name }));
      setPath(value.path);
      setContent(value.content);
      setOriginal(value.content);
    }, 'File loaded.');
  return (
    <section className="panel">
      <p className="eyebrow">MAKE IT YOURS</p>
      <h2>Configuration files</h2>
      <p>
        Edit plugin and mod configuration after the server has generated it. Save while stopped;
        each save creates a recovery checkpoint.
      </p>
      <div className="file-workspace">
        <nav aria-label="Configuration files">
          {files.length ? (
            files.map((file) => (
              <button
                className={path === file.path ? 'selected' : ''}
                key={file.path}
                onClick={() => open(file.path)}
              >
                <FileText size={14} />
                <span>{file.path}</span>
              </button>
            ))
          ) : (
            <p>No configuration files yet. Start the server once after installing content.</p>
          )}
        </nav>
        <div className="file-editor">
          {path ? (
            <>
              <label>
                {path}
                <textarea
                  spellCheck={false}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  disabled={server.state !== 'offline' || busy}
                  aria-label="Configuration file contents"
                />
              </label>
              <button
                className="button"
                disabled={
                  busy || server.state !== 'offline' || !!server.operation || content === original
                }
                onClick={() =>
                  perform(async () => {
                    await api(base(server) + '/files', 'POST', { path, content });
                    setOriginal(content);
                  }, 'Configuration save queued.')
                }
              >
                <Check size={15} />
                Back up & save
              </button>
            </>
          ) : (
            <p>Select a configuration file to view it.</p>
          )}
        </div>
      </div>
    </section>
  );
}
