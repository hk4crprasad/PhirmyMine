import React, { useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  ArrowUpRight,
  Package,
  Download,
  RotateCcw,
  Search,
  FileText,
  Check,
  Power,
  Trash2,
  TrendingUp,
  SlidersHorizontal,
  X,
  Upload,
} from 'lucide-react';
import {
  contentCategories,
  contentSorts,
  type ContentSort,
  type ContentCategory,
} from '../server/catalog/filters.ts';
import { RuntimeCard, type RuntimeOption } from './runtime-card.tsx';
import { JAVA_HEAP_MIB } from '../server/limits.ts';
type Server = {
  id: string;
  name: string;
  isOwner?: boolean;
  permissions?: string[];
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
  const [options, setOptions] = useState<RuntimeOption[]>([]),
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
        <ol className="install-steps" aria-label="Installation steps">
          <li>
            <span>1</span>Choose software
          </li>
          <li>
            <span>2</span>Pick a version
          </li>
          <li>
            <span>3</span>Review & install
          </li>
        </ol>
        <div className="software-grid">
          {options.map((option) => (
            <RuntimeCard
              key={option.id}
              option={option}
              selected={selected === option.id}
              onSelect={() => setSelected(option.id)}
            />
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
          <h3>
            <ShieldCheck size={19} /> Review this change
          </h3>
          <p className="install-summary">
            <strong>
              {options.find((v) => v.id === selected)?.name || selected} {version}
            </strong>
            <span>{loading ? 'Loading compatible builds…' : 'Build / loader ' + build}</span>
          </p>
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
type CatalogProject = {
  id: string;
  title: string;
  author: string;
  description: string;
  downloads: number;
  icon?: string;
};
type ContentRelease = { id: string; name: string; type: string };
type InstallPlan = {
  id: string;
  clientRequired: boolean;
  warnings: string[];
  packages: { projectId: string; name: string; version: string; clientRequired: boolean }[];
};

function ContentInstallReview({
  server,
  api,
  perform,
  project,
  locked,
  onClose,
}: Pick<Props, 'server' | 'api' | 'perform'> & {
  locked: boolean;
  onClose: () => void;
  project: CatalogProject;
}) {
  const endpoint = base(server) + '/addons';
  const title = project.title;
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<ContentRelease[] | null>(null);
  const [version, setVersion] = useState('');
  const [versionsError, setVersionsError] = useState('');
  const [review, setReview] = useState<{ version: string; plan?: InstallPlan; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [installError, setInstallError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    let active = true;
    api(endpoint + '/' + encodeURIComponent(project.id) + '/versions')
      .then(({ versions: releases }: { versions: ContentRelease[] }) => {
        if (!active) return;
        setVersions(releases);
        setVersion(
          (releases.find((release) => release.type === 'release') ?? releases[0])?.id ?? '',
        );
      })
      .catch((error: Error) => {
        if (active) setVersionsError(error.message);
      });
    return () => {
      active = false;
    };
  }, [api, endpoint, project]);
  useEffect(() => {
    if (!version) return;
    let active = true;
    api(endpoint + '/plan', 'POST', { versionId: version })
      .then((plan: InstallPlan) => {
        if (active) setReview({ version, plan });
      })
      .catch((error: Error) => {
        if (active) setReview({ version, error: error.message });
      });
    return () => {
      active = false;
    };
  }, [api, endpoint, version, attempt]);
  const current = review?.version === version ? review : undefined;
  const plan = current?.plan;
  return (
    <dialog
      ref={dialog}
      className="install-preview catalog-dialog"
      aria-labelledby="install-title"
      onCancel={onClose}
    >
      <div className="catalog-dialog-heading">
        <div>
          <p className="eyebrow">REVIEW INSTALLATION</p>
          <h3 id="install-title">{title}</h3>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close installation review"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>
      {versionsError ? (
        <div className="notice error" role="alert">
          {versionsError}
        </div>
      ) : !versions ? (
        <p role="status">Looking up compatible releases…</p>
      ) : !versions.length ? (
        <p>No compatible releases are available for this server.</p>
      ) : (
        <>
          <label>
            Compatible release
            <select
              value={version}
              onChange={(event) => {
                setVersion(event.target.value);
                setReview(undefined);
                setInstallError('');
              }}
            >
              {versions?.map((release) => (
                <option value={release.id} key={release.id}>
                  {release.name} · {release.type}
                </option>
              ))}
            </select>
          </label>

          {!current && <p role="status">Checking required dependencies…</p>}
          {current?.error && (
            <div className="notice error" role="alert">
              {current.error}
            </div>
          )}
          {plan && (
            <>
              <p>
                {plan.packages.length > 1
                  ? 'This release and its required dependencies'
                  : 'This release has no additional packages to install.'}
              </p>
              <div className="dependency-list">
                {plan.packages.map((addon) => (
                  <div key={addon.projectId}>
                    <Check size={14} aria-hidden="true" />
                    <span>
                      {addon.name}
                      <small>
                        {addon.version}
                        {addon.clientRequired ? ' · required on clients too' : ''}
                      </small>
                    </span>
                  </div>
                ))}
              </div>
              {plan.clientRequired && (
                <div className="notice">Players need matching client mods to join this server.</div>
              )}
              {plan.warnings.map((message, index) => (
                <p key={index}>{message}</p>
              ))}
              {server.state !== 'offline' && <p>Stop the server before installing this release.</p>}
              {server.operation && <p>Wait for the current server operation to finish.</p>}
              <p>Phirmy saves a recovery checkpoint before installing.</p>
              {installError && (
                <div className="notice error" role="alert">
                  {installError}
                </div>
              )}
              <button
                className="button"
                disabled={locked}
                onClick={() =>
                  perform(async () => {
                    setInstallError('');
                    try {
                      await api(endpoint + '/install', 'POST', { planId: plan.id });
                    } catch (error) {
                      setInstallError((error as Error).message);
                      throw error;
                    }
                    onClose();
                  }, title + ' installation queued.')
                }
              >
                <Download size={15} /> Back up &amp; install
              </button>
            </>
          )}
          {current && (
            <button
              type="button"
              className="text-button"
              disabled={locked && !!plan}
              onClick={() => {
                setReview(undefined);
                setInstallError('');
                setAttempt((value) => value + 1);
              }}
            >
              {plan ? 'Refresh compatibility check' : 'Retry compatibility check'}
            </button>
          )}
        </>
      )}
    </dialog>
  );
}

function JarUpload({
  server,
  api,
  perform,
  busy,
  directory,
}: Props & { directory: 'mods' | 'plugins' }) {
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  return (
    <>
      <input
        ref={picker}
        type="file"
        accept=".jar"
        aria-label="Select a mod or plugin JAR"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          if (!/\.jar$/i.test(file.name) || !file.size || file.size > 64 * 1024 * 1024) {
            setError('Choose a JAR file up to 64 MiB.');
            return;
          }
          setError('');
          void perform(
            async () => {
              const params = new URLSearchParams({ path: directory + '/' + file.name });
              await api(base(server) + '/files/upload?' + params, 'POST', file);
            },
            'Uploaded ' + file.name + ' to ' + directory + '/.',
          );
        }}
      />
      <button
        type="button"
        className="button outline"
        disabled={busy}
        onClick={() => picker.current?.click()}
      >
        <Upload size={16} aria-hidden="true" /> Upload {directory === 'mods' ? 'mod' : 'plugin'} JAR
      </button>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function ContentPage({
  server,
  api,
  perform,
  busy,
  initialQuery = '',
}: Props & { initialQuery?: string }) {
  const endpoint = base(server);
  const [query, setQuery] = useState(initialQuery);
  const [request, setRequest] = useState<{
    query: string;
    offset: number;
    sort: ContentSort;
    category: ContentCategory | '';
  }>({ query: initialQuery, offset: 0, sort: 'relevance', category: '' });
  const [popular, setPopular] = useState<CatalogProject[]>([]);
  const [catalog, setCatalog] = useState<{
    request: typeof request;
    hits?: CatalogProject[];
    total?: number;
    error?: string;
  }>();
  const [installed, setInstalled] = useState<any[] | null>(null);
  const [installedError, setInstalledError] = useState('');
  const [project, setProject] = useState<CatalogProject | null>(null);
  const locked = busy || server.state !== 'offline' || !!server.operation;
  const kind = ['crossplay', 'paper', 'purpur'].includes(server.runtime.software)
    ? 'Plugins'
    : 'Mods';
  const supported = !['vanilla', 'bedrock'].includes(server.runtime.software);

  useEffect(() => {
    if (query.trim() === request.query) return;
    const timer = window.setTimeout(
      () => setRequest((current) => ({ ...current, query: query.trim(), offset: 0 })),
      300,
    );
    return () => window.clearTimeout(timer);
  }, [query, request.query]);
  useEffect(() => {
    if (!supported) return;
    let active = true;
    const params = new URLSearchParams({
      q: request.query,
      offset: String(request.offset),
      sort: request.sort,
    });
    if (request.category) params.set('category', request.category);
    api(endpoint + '/addons/search?' + params)
      .then(({ hits, total_hits }) => {
        if (active) setCatalog({ request, hits, total: total_hits });
      })
      .catch((error: Error) => {
        if (active) setCatalog({ request, error: error.message });
      });
    return () => {
      active = false;
    };
  }, [api, endpoint, request, supported]);
  useEffect(() => {
    if (!supported) return;
    let active = true;
    api(endpoint + '/addons/search?sort=downloads&limit=3')
      .then(({ hits }) => {
        if (active) setPopular(hits);
      })
      .catch(() => {
        // Suggestions are optional; the regular catalog exposes its own errors and retry.
      });
    return () => {
      active = false;
    };
  }, [api, endpoint, supported]);

  useEffect(() => {
    let active = true;
    setInstalledError('');
    api(endpoint + '/software')
      .then((value) => {
        if (active) setInstalled(value.installed);
      })
      .catch((error: Error) => {
        if (active) setInstalledError(error.message);
      });
    return () => {
      active = false;
    };
  }, [api, endpoint, server.operation?.id, server.state]);

  const current =
    catalog?.request === request && request.query === query.trim() ? catalog : undefined;
  const hits = current?.hits ?? [];
  const search = () => setRequest((current) => ({ ...current, query: query.trim(), offset: 0 }));
  const showPopular =
    !query.trim() && !request.category && request.offset === 0 && popular.length > 0;
  const visibleHits = showPopular
    ? hits.filter((item) => !popular.some((suggestion) => suggestion.id === item.id))
    : hits;
  const sortLabels: Record<ContentSort, string> = {
    relevance: 'Best match',
    downloads: 'Most downloaded',
    newest: 'Newest',
    updated: 'Recently updated',
  };
  const renderProject = (item: CatalogProject) => {
    const addon = installed?.find((value) => value.projectId === item.id);
    return (
      <article key={item.id}>
        <div>
          <div className="catalog-project">
            <span className="catalog-project-icon">
              <Package size={22} aria-hidden="true" />
              {item.icon?.startsWith('https://cdn.modrinth.com/') && (
                <img
                  src={item.icon}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              )}
            </span>
            <div>
              <h3>{item.title}</h3>
              <small>
                by {item.author} · {item.downloads.toLocaleString()} downloads
              </small>
            </div>
          </div>
          <p>{item.description}</p>
        </div>
        <button
          className="button outline"
          onClick={() => setProject(item)}
          aria-label={`${addon ? 'Review update for' : 'Review install for'} ${item.title}`}
        >
          <Download size={15} aria-hidden="true" /> {addon ? 'Review update' : 'Review install'}
        </button>
      </article>
    );
  };
  return (
    <>
      <section className="panel content-catalog">
        <p className="eyebrow">BUILD ON YOUR WORLD</p>
        <h2>{kind}</h2>
        <p>Browse compatible projects and review the version and dependencies before installing.</p>
        {!supported ? (
          <div className="notice">
            {server.runtime.software === 'vanilla'
              ? 'Choose Fabric, Forge or NeoForge for mods, or Paper/Purpur for plugins.'
              : 'Native Bedrock uses behaviour and resource packs.'}
          </div>
        ) : (
          <>
            {(server.isOwner !== false || server.permissions?.includes('files')) && (
              <JarUpload
                server={server}
                api={api}
                perform={perform}
                busy={busy}
                directory={kind === 'Plugins' ? 'plugins' : 'mods'}
              />
            )}
            <div className="catalog-context">
              <span>
                <Check size={14} aria-hidden="true" />{' '}
                {server.runtime.software === 'crossplay'
                  ? 'Paper crossplay'
                  : server.runtime.software}{' '}
                · {server.runtime.version}
              </span>
              <span>Modrinth</span>
            </div>
            <form
              className="catalog-search content-filters"
              onSubmit={(event) => {
                event.preventDefault();
                search();
              }}
            >
              <label className="catalog-query">
                Search {kind.toLowerCase()}
                <div className="catalog-query-field">
                  <Search size={17} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder={kind === 'Plugins' ? 'Try LuckPerms' : 'Try Lithium'}
                    value={query}
                    maxLength={100}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
              </label>
              <label>
                Category
                <select
                  value={request.category}
                  onChange={(event) =>
                    setRequest({
                      ...request,
                      query: query.trim(),
                      category: event.target.value as ContentCategory | '',
                      offset: 0,
                    })
                  }
                >
                  <option value="">All categories</option>
                  {contentCategories.map((category) => (
                    <option value={category} key={category}>
                      {category.replaceAll('-', ' ')}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Sort by
                <select
                  value={request.sort}
                  onChange={(event) =>
                    setRequest({
                      ...request,
                      query: query.trim(),
                      sort: event.target.value as ContentSort,
                      offset: 0,
                    })
                  }
                >
                  {contentSorts.map((sort) => (
                    <option key={sort} value={sort}>
                      {sortLabels[sort]}
                    </option>
                  ))}
                </select>
              </label>
              {(query || request.category || request.sort !== 'relevance') && (
                <button
                  className="button outline"
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setRequest({ query: '', category: '', sort: 'relevance', offset: 0 });
                  }}
                >
                  <SlidersHorizontal size={15} aria-hidden="true" /> Reset
                </button>
              )}
            </form>
            {showPopular && (
              <section className="catalog-popular" aria-labelledby="catalog-popular-heading">
                <div className="catalog-result-heading">
                  <h3 id="catalog-popular-heading">
                    <TrendingUp size={17} aria-hidden="true" /> Popular {kind.toLowerCase()}
                  </h3>
                  <small>Most downloaded for your server</small>
                </div>
                <div className="catalog-results">{popular.map(renderProject)}</div>
              </section>
            )}
            <div className="catalog-result-heading">
              <h3>
                {request.query || request.category
                  ? 'Search results'
                  : 'Browse ' + kind.toLowerCase()}
              </h3>
              <small role="status">
                {!current
                  ? 'Finding compatible projects…'
                  : current.total !== undefined
                    ? current.total.toLocaleString() + ' projects'
                    : ''}
              </small>
            </div>
            {current?.error && (
              <div className="notice error" role="alert">
                {current.error}{' '}
                <button className="text-button" onClick={search}>
                  Try again
                </button>
              </div>
            )}
            {current?.hits && !hits.length && (
              <p>No compatible projects found. Try another search or clear the category filter.</p>
            )}
            <div className="catalog-results">{visibleHits.map(renderProject)}</div>
            {current?.hits &&
              (request.offset > 0 || request.offset + hits.length < (current.total ?? 0)) && (
                <div className="row-actions catalog-pagination">
                  <button
                    className="button outline"
                    disabled={request.offset === 0}
                    onClick={() =>
                      setRequest({ ...request, offset: Math.max(0, request.offset - 20) })
                    }
                  >
                    Previous
                  </button>
                  <button
                    className="button outline"
                    disabled={
                      request.offset + hits.length >= (current.total ?? 0) ||
                      request.offset >= 10000
                    }
                    onClick={() => setRequest({ ...request, offset: request.offset + 20 })}
                  >
                    Next
                  </button>
                </div>
              )}
            {project && (
              <ContentInstallReview
                server={server}
                api={api}
                perform={perform}
                locked={locked}
                project={project}
                onClose={() => setProject(null)}
              />
            )}
          </>
        )}
      </section>
      <section className="panel">
        <h2>Installed content</h2>
        <p>
          Stop the server to enable, disable, update or remove a project. Configuration files remain
          when its JAR is removed.
        </p>
        {installedError ? (
          <div className="notice error" role="alert">
            {installedError}
          </div>
        ) : !installed ? (
          <p role="status">Loading installed projects…</p>
        ) : installed.length ? (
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
        This plan has a {JAVA_HEAP_MIB / 1024} GiB Java heap and 2 GiB disk. Choose small packs; a
        catalog listing does not mean a large pack will fit.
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
