import React, { useEffect, useRef, useState } from 'react';
import { zip } from 'fflate';
import {
  Globe,
  FolderOpen,
  Download,
  Upload,
  SlidersHorizontal,
  Sparkles,
  WandSparkles,
  Save,
  Search,
  RotateCcw,
  Trash2,
  ArrowUpCircle,
  LoaderCircle,
  RefreshCw,
  Check,
  X,
  Package,
} from 'lucide-react';

const archiveLimit = 64 * 1024 ** 2;

async function packWorldFolder(files: File[], dimension: boolean) {
  const entries = files.filter((file) => {
    const parts = file.webkitRelativePath.split('/').slice(1);
    return !parts.some((part) => part.startsWith('.')) && file.name !== 'session.lock';
  });
  if (!dimension && !entries.some((file) => file.name === 'level.dat'))
    throw new Error('Select the world folder that contains level.dat.');
  if (
    entries.length > 30000 ||
    entries.reduce((size, file) => size + file.size, 0) > 2 * archiveLimit
  )
    throw new Error('Choose a folder up to 128 MiB or upload a compressed ZIP.');

  const contents: Record<string, Uint8Array> = Object.create(null);
  for (const file of entries)
    contents[file.webkitRelativePath] = new Uint8Array(await file.arrayBuffer());
  return new Promise<Blob>((resolve, reject) =>
    zip(contents, { level: 1 }, (error, bytes) => {
      if (error) reject(error);
      else resolve(new Blob([bytes], { type: 'application/zip' }));
    }),
  );
}

type World = {
  path: string;
  name: string;
  edition: string;
  dimension?: boolean;
  importDimension?: boolean;
};
type ImportTarget =
  | { kind: 'existing'; path: string }
  | { kind: 'new'; name: string }
  | { kind: 'dimension'; id: string };
const standardDimensions = {
  'minecraft:overworld': 'Overworld',
  'minecraft:the_nether': 'Nether',
  'minecraft:the_end': 'The End',
};
const dimensionPattern =
  /^[a-z0-9_-][a-z0-9_.-]*:(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/;
const worldNamePattern = /^[A-Za-z0-9][A-Za-z0-9_ -]{0,63}$/;

type Props = {
  server: any;
  api: (path: string, method?: string, body?: any) => Promise<any>;
  perform: (task: () => Promise<any>, message?: string) => Promise<void>;
  busy: boolean;
  navigate: (tab: string) => void;
  openFiles: (path: string) => void;
  openWorldEdit: () => void;
  apiOrigin: string;
};

function Toggle({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={'world-toggle ' + (checked ? 'on' : '')}
      onClick={() => onChange(!checked)}
    >
      <span>{checked ? <Check size={12} /> : <X size={12} />}</span>
      <strong>{checked ? 'On' : 'Off'}</strong>
    </button>
  );
}

function WorldOptions({ world, ...props }: Props & { world: World }) {
  const { server, api, perform, busy, navigate } = props;
  const endpoint = '/v1/servers/' + server.id + '/worlds/options';
  const [saved, setSaved] = useState<any>();
  const [values, setValues] = useState<any>();
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [reload, setReload] = useState(0);
  const locked = busy || server.state !== 'offline' || !!server.operation;
  useEffect(() => {
    let active = true;
    setError('');
    setValues(undefined);
    api(endpoint + '?' + new URLSearchParams({ path: world.path }))
      .then((data) => {
        if (active) {
          setSaved(data);
          setValues(data);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [endpoint, world.path, reload, server.operation?.id]);
  const update = (key: string, value: any) => setValues((old: any) => ({ ...old, [key]: value }));
  const toggle = (key: string, label: string, help?: string) => (
    <div className="world-option">
      <div>
        <strong>{label}</strong>
        {help && <small>{help}</small>}
      </div>
      <Toggle
        label={label}
        checked={!!values[key]}
        disabled={locked}
        onChange={(value) => update(key, value)}
      />
    </div>
  );
  return (
    <section className="panel world-options" aria-labelledby="world-options-heading">
      <div className="world-section-heading">
        <div>
          <p className="eyebrow">YOUR WORLD, YOUR RULES</p>
          <h2 id="world-options-heading">{world.name} options</h2>
        </div>
        <button className="button outline" onClick={() => setReload((old) => old + 1)}>
          <RefreshCw size={16} />
          Refresh
        </button>
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {!values && !error && (
        <p role="status">
          <LoaderCircle size={16} className="spin" /> Reading world settings…
        </p>
      )}
      {values && !values.editable && (
        <>
          <p>Manage this native Bedrock world’s gameplay settings in World settings.</p>
          <button className="button" onClick={() => navigate('options')}>
            <SlidersHorizontal size={16} />
            Open World settings
          </button>
        </>
      )}
      {values?.editable && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const patch: any = { path: world.path, revision: saved.revision };
            for (const key of [
              'hardcore',
              'difficulty',
              'gamemode',
              'seed',
              'bonusChest',
              'structures',
              'spawn',
              'dayTime',
              'raining',
              'thundering',
              'features',
              'enabledPacks',
              'disabledPacks',
            ])
              if (JSON.stringify(values[key]) !== JSON.stringify(saved[key]))
                patch[key] = values[key];
            const rules: Record<string, string> = {};
            for (const [key, rule] of Object.entries<any>(values.rules))
              if (rule.value !== saved.rules[key].value) rules[key] = rule.value;
            if (Object.keys(rules).length) patch.rules = rules;
            if (Object.keys(patch).length === 2) return;
            void perform(
              () => api(endpoint, 'POST', patch),
              'World options queued. They apply before the next start.',
            );
          }}
        >
          <p>
            Changes apply to the saved world when the server is offline. A recovery checkpoint is
            created before each change.
          </p>
          {values.scope && <p className="fine-print">Editing {values.scope}</p>}
          <fieldset disabled={locked}>
            <div className="world-options-grid">
              <label className="world-option-field">
                Difficulty
                <select
                  value={values.difficulty}
                  onChange={(e) => update('difficulty', Number(e.target.value))}
                >
                  {['Peaceful', 'Easy', 'Normal', 'Hard'].map((name, index) => (
                    <option key={name} value={index}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="world-option-field">
                Default game mode
                <select
                  value={values.gamemode}
                  onChange={(e) => update('gamemode', Number(e.target.value))}
                >
                  {['Survival', 'Creative', 'Adventure', 'Spectator'].map((name, index) => (
                    <option key={name} value={index}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {toggle('hardcore', 'Hardcore')}
              {toggle('structures', 'Generate structures', 'Affects newly generated chunks.')}
              {toggle('bonusChest', 'Bonus chest', 'Used during initial world generation.')}
              <label className="world-option-field">
                World seed
                <input
                  aria-label="World seed"
                  value={values.seed}
                  onChange={(e) => update('seed', e.target.value)}
                  inputMode="numeric"
                  pattern="-?[0-9]{1,20}"
                />
                <small>Changing the seed affects new terrain. Existing chunks stay saved.</small>
              </label>
            </div>
            <details className="world-detail">
              <summary>Spawn, time and weather</summary>
              <div className="world-options-grid">
                {['x', 'y', 'z'].map((axis) => (
                  <label className="world-option-field" key={axis}>
                    Spawn {axis.toUpperCase()}
                    <input
                      type="number"
                      step="1"
                      min="-30000000"
                      max="30000000"
                      value={values.spawn[axis]}
                      onChange={(e) =>
                        update('spawn', { ...values.spawn, [axis]: Number(e.target.value) })
                      }
                    />
                  </label>
                ))}
                <label className="world-option-field">
                  World day time
                  <input
                    value={values.dayTime}
                    inputMode="numeric"
                    pattern="-?[0-9]{1,20}"
                    onChange={(e) => update('dayTime', e.target.value)}
                  />
                  <small>0 is sunrise, 6000 is noon, 18000 is midnight.</small>
                </label>
                {toggle('raining', 'Rain')}
                {toggle('thundering', 'Thunder')}
              </div>
            </details>
            <details className="world-detail">
              <summary>Datapacks and experimental features</summary>
              <p>
                Use the saved pack identifiers shown below. Upload datapack ZIPs into this world’s
                datapacks folder through Files. Experimental features can affect world
                compatibility.
              </p>
              <div className="world-options-grid">
                {(['enabledPacks', 'disabledPacks', 'features'] as const).map((key, index) => (
                  <label className="world-option-field" key={key}>
                    {['Enabled datapacks', 'Disabled datapacks', 'Enabled features'][index]}
                    <textarea
                      value={values[key].join('\n')}
                      readOnly={key === 'features' && values.featuresSupported === false}
                      onChange={(e) => update(key, e.target.value.split('\n').filter(Boolean))}
                      spellCheck={false}
                      rows={4}
                    />
                    <small>
                      {key === 'features' && values.featuresSupported === false
                        ? 'This version manages features through datapacks.'
                        : 'One identifier per line.'}
                    </small>
                  </label>
                ))}
              </div>
            </details>
            <div className="world-rules-heading">
              <h3>Gamerules</h3>
              <label className="world-search">
                <Search size={17} />
                <input
                  type="search"
                  placeholder="Find a gamerule…"
                  aria-label="Find a gamerule"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>
            <div className="world-options-grid">
              {Object.entries<any>(values.rules)
                .filter(([key]) =>
                  key
                    .toLowerCase()
                    .replaceAll('_', ' ')
                    .includes(search.toLowerCase().replaceAll('_', ' ')),
                )
                .map(([key, rule]) => (
                  <div className="world-option" key={key}>
                    <div>
                      <label htmlFor={'rule-' + key}>
                        {key
                          .replace(/^minecraft:/, '')
                          .replace(/([a-z])([A-Z])/g, '$1 $2')
                          .replaceAll('_', ' ')}
                      </label>
                      <small>{key}</small>
                    </div>
                    {rule.boolean ? (
                      <Toggle
                        label={key}
                        checked={rule.value === 'true'}
                        disabled={locked}
                        onChange={(checked) =>
                          update('rules', {
                            ...values.rules,
                            [key]: { ...rule, value: String(checked) },
                          })
                        }
                      />
                    ) : (
                      <input
                        id={'rule-' + key}
                        aria-label={key}
                        type="number"
                        step="1"
                        value={rule.value}
                        onChange={(e) =>
                          update('rules', {
                            ...values.rules,
                            [key]: { ...rule, value: e.target.value },
                          })
                        }
                      />
                    )}
                  </div>
                ))}
            </div>
            {!Object.keys(values.rules).length && (
              <p>This saved world does not contain a gamerule list yet.</p>
            )}
          </fieldset>
          <div className="world-save">
            <button className="button" disabled={locked}>
              <Save size={17} />
              Save world options
            </button>
            {locked && <small>Stop the server to save changes.</small>}
          </div>
        </form>
      )}
    </section>
  );
}

export function WorldsPage(props: Props) {
  const { server, api, perform, busy, navigate, openFiles, openWorldEdit, apiOrigin } = props;
  const endpoint = '/v1/servers/' + server.id + '/worlds';
  const [data, setData] = useState<any>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<World>();
  const [view, setView] = useState<'list' | 'options' | 'generate' | 'import' | 'maintenance'>(
    'list',
  );
  const [confirmation, setConfirmation] = useState('');
  const [maintenance, setMaintenance] = useState<'optimize' | 'reset'>('optimize');
  const [seed, setSeed] = useState('');
  const [type, setType] = useState('normal');
  const [structures, setStructures] = useState(true);
  const [hardcore, setHardcore] = useState(false);
  const [generator, setGenerator] = useState('{}');
  const [uploading, setUploading] = useState('');
  const [uploaded, setUploaded] = useState<{ id: string; bytes: number }>();
  const [destination, setDestination] = useState('primary');
  const [destinationName, setDestinationName] = useState('');
  const importHeading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const native = server.runtime.edition === 'bedrock';
  const locked = busy || !!uploading || server.state !== 'offline' || !!server.operation;
  const can = (permission: string) =>
    !server.permissions || server.permissions.includes(permission);
  const canUpgrade = ['vanilla', 'paper', 'purpur', 'crossplay'].includes(server.runtime.software);
  const importingDimension = selected
    ? !!selected.dimension || !!selected.importDimension
    : !['primary', 'new'].includes(destination);
  const stagedUpload = uploaded || data?.uploads?.[0];
  const importTarget: ImportTarget | undefined = selected
    ? { kind: 'existing', path: selected.path }
    : destination === 'new'
      ? { kind: 'new', name: destinationName.trim() }
      : importingDimension
        ? { kind: 'dimension', id: destination === 'custom' ? destinationName.trim() : destination }
        : undefined;
  const validDestination =
    (importTarget?.kind !== 'new' || worldNamePattern.test(importTarget.name)) &&
    (importTarget?.kind !== 'dimension' || dimensionPattern.test(importTarget.id));
  useEffect(() => {
    if (view === 'import') importHeading.current?.focus();
  }, [view, selected?.path]);
  useEffect(() => {
    let active = true;
    api(endpoint)
      .then((result) => {
        if (active) {
          setData(result);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [endpoint, reload, server.operation?.id]);
  const open = (next: typeof view, world?: World) => {
    setView(next);
    setSelected(world);
    setDestination('primary');
    setDestinationName('');
    setUploaded(undefined);
    setConfirmation('');
    setError('');
  };
  const worldAction = (action: string, world: World, extra: any = {}) =>
    perform(
      () => api(endpoint + '/action', 'POST', { action, path: world.path, ...extra }),
      action === 'export'
        ? 'Creating your world ZIP. Its download appears below when ready.'
        : 'World action queued. A recovery checkpoint will be saved first.',
    );
  const uploadWorld = async (event: React.ChangeEvent<HTMLInputElement>, folder = false) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (!files.length) return;
    setUploading(folder ? 'Packing world folder…' : 'Uploading world…');
    setError('');
    try {
      const archive = folder ? await packWorldFolder(files, importingDimension) : files[0];
      if (archive.size > archiveLimit) throw new Error('Choose a world ZIP up to 64 MiB.');
      setUploading('Uploading world…');
      const result = await api(endpoint + '/upload', 'POST', archive);
      setUploaded({ id: result.uploadId, bytes: result.bytes });
      setReload((old) => old + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'World upload failed.');
    } finally {
      setUploading('');
    }
  };
  return (
    <div className="world-workspace">
      <section className="panel">
        <div className="world-section-heading">
          <div>
            <p className="eyebrow">BUILD YOUR NEXT CHAPTER</p>
            <h2>Worlds</h2>
            <p>Manage your maps, dimensions and the rules your players live by.</p>
          </div>
          <div className="row-actions">
            <button className="button outline" onClick={() => open('import')}>
              <Upload size={17} />
              Upload world
            </button>
            <button className="button" onClick={() => open('generate')}>
              <Sparkles size={17} />
              Generate world
            </button>
          </div>
        </div>
        {error && (
          <div className="notice error" role="alert">
            {error}
            <button className="text-button" onClick={() => setReload((old) => old + 1)}>
              Try again
            </button>
          </div>
        )}
        {!data && !error && (
          <p role="status">
            <LoaderCircle size={17} className="spin" /> Loading your worlds…
          </p>
        )}
        {data?.worlds?.map((world: World) => (
          <article className="world-card" key={world.path}>
            <div className="world-identity">
              <span className="world-icon">
                <Globe size={30} />
              </span>
              <div>
                <h3>{world.name}</h3>
                <small>
                  {world.edition === 'bedrock' ? 'Bedrock' : 'Java'} · {world.path}
                </small>
              </div>
            </div>
            <div className="world-card-actions">
              <button
                className="button outline"
                disabled={!!uploading}
                onClick={() => open('import', world)}
                aria-label={'Upload to ' + world.name}
              >
                <Upload size={16} />
                Upload
              </button>
              <button className="button outline" onClick={() => open('options', world)}>
                <SlidersHorizontal size={16} />
                Options
              </button>
              <button
                className="button outline"
                disabled={!can('files')}
                onClick={() => openFiles(world.path)}
              >
                <FolderOpen size={16} />
                Files
              </button>
              <button
                className="button outline"
                disabled={locked}
                onClick={() => void worldAction('export', world)}
              >
                <Download size={16} />
                Download
              </button>
              {!native && (
                <button
                  className="text-button"
                  onClick={() => {
                    setMaintenance('optimize');
                    open('maintenance', world);
                  }}
                >
                  <WandSparkles size={16} />
                  Optimize
                </button>
              )}
              <button
                className="text-button danger"
                onClick={() => {
                  setMaintenance('reset');
                  open('maintenance', world);
                }}
              >
                <RotateCcw size={16} />
                Reset
              </button>
            </div>
          </article>
        ))}
        {data && !data.worlds.length && (
          <div className="world-empty">
            <Globe size={36} />
            <h3>Your landscape starts here</h3>
            <p>
              Generate a fresh world, upload a ZIP, or start the server to create its default world.
            </p>
          </div>
        )}
        {server.state !== 'offline' && (
          <div className="notice">
            Your world is {server.state}. Stop it before importing, exporting or changing saved
            world data.
          </div>
        )}
        {canUpgrade && data?.worlds?.length > 0 && (
          <div className="world-option world-upgrade">
            <div>
              <strong>
                <ArrowUpCircle size={17} /> Force upgrade on next start
              </strong>
              <small>
                Converts all saved chunks to the selected Minecraft version. The next start can take
                longer.
              </small>
            </div>
            <Toggle
              label="Force upgrade on next start"
              checked={!!data.forceUpgrade}
              disabled={locked}
              onChange={(enabled) => void worldAction('upgrade', data.worlds[0], { enabled })}
            />
          </div>
        )}
        {data?.exports?.length > 0 && (
          <div className="world-exports">
            <h3>World downloads</h3>
            {data.exports.map((item: any) => (
              <div className="catalog-row" key={item.id}>
                <div>
                  <strong>World ZIP</strong>
                  <small>
                    {new Date(item.created_at).toLocaleString()} ·{' '}
                    {item.status === 'done'
                      ? 'Available for 24 hours'
                      : item.status === 'failed'
                        ? 'Export failed'
                        : 'Preparing archive…'}
                  </small>
                </div>
                {item.status === 'done' && (
                  <a className="button outline" href={apiOrigin + endpoint + '/exports/' + item.id}>
                    <Download size={16} />
                    Download ZIP
                  </a>
                )}
                {item.status === 'failed' && (
                  <span className="notice error">{item.error || 'Retry the download action.'}</span>
                )}
              </div>
            ))}
          </div>
        )}
        <div className="world-shortcuts">
          <button
            className="text-button"
            disabled={!can('backups')}
            onClick={() => navigate('backups')}
          >
            <RotateCcw size={16} />
            Backups & recovery
          </button>
          <button className="text-button" onClick={() => setReload((old) => old + 1)}>
            <RefreshCw size={16} />
            Refresh worlds
          </button>
        </div>
      </section>
      {!native && (
        <section className="worldedit-callout">
          <span className="world-icon">
            <WandSparkles size={28} />
          </span>
          <div>
            <h3>Build bigger with WorldEdit</h3>
            <p>
              Copy, paste, shape terrain and work with schematics in Minecraft. Choose a release
              compatible with your server.
            </p>
          </div>
          <button className="button outline" disabled={!can('content')} onClick={openWorldEdit}>
            <Package size={16} />
            Find WorldEdit
          </button>
        </section>
      )}
      {view !== 'list' && (
        <div className="world-back">
          <button className="text-button" onClick={() => open('list')}>
            ← Back to worlds
          </button>
        </div>
      )}
      {view === 'options' && selected && (
        <WorldOptions key={selected.path} world={selected} {...props} />
      )}
      {view === 'generate' && (
        <section className="panel">
          <h2>Generate a new world</h2>
          <p>
            Replace the current world and its dimensions with fresh terrain. Your previous world is
            saved in a recovery checkpoint.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void perform(async () => {
                await api(endpoint + '/generate', 'POST', {
                  confirmName: confirmation,
                  seed,
                  type,
                  structures,
                  hardcore,
                  generator: JSON.parse(generator),
                });
                open('list');
              }, 'Fresh world queued. Start the server when generation settings finish saving.');
            }}
          >
            <fieldset disabled={locked}>
              <div className="world-options-grid">
                <label className="world-option-field">
                  World seed
                  <input
                    value={seed}
                    onChange={(e) => setSeed(e.target.value)}
                    maxLength={64}
                    placeholder="Random seed"
                  />
                </label>
                <label className="world-option-field">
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
                {!native && (
                  <>
                    <div className="world-option">
                      <strong>Generate structures</strong>
                      <Toggle
                        label="Generate structures"
                        checked={structures}
                        onChange={setStructures}
                      />
                    </div>
                    <div className="world-option">
                      <strong>Hardcore</strong>
                      <Toggle label="Hardcore" checked={hardcore} onChange={setHardcore} />
                    </div>
                  </>
                )}
              </div>
              {!native && (
                <details className="world-detail">
                  <summary>Advanced generator settings</summary>
                  <label>
                    Generator JSON
                    <textarea
                      value={generator}
                      onChange={(e) => setGenerator(e.target.value)}
                      rows={4}
                      spellCheck={false}
                    />
                  </label>
                </details>
              )}
              <label>
                Type “{server.name}” to{' '}
                {destination === 'new' ? 'add the world' : 'confirm replacement'}
                <input
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  autoComplete="off"
                />
              </label>
            </fieldset>
            <button className="button" disabled={locked || confirmation !== server.name}>
              <Sparkles size={17} />
              Back up & generate
            </button>
          </form>
        </section>
      )}
      {view === 'import' && (
        <section className="panel">
          <h2 ref={importHeading} tabIndex={-1}>
            {selected ? 'Upload to ' + selected.name : 'Upload your world'}
          </h2>
          {!selected && (
            <div className="world-options-grid">
              <label>
                Import destination
                <select
                  value={destination}
                  disabled={!!uploading}
                  onChange={(event) => {
                    setDestination(event.target.value);
                    setDestinationName('');
                    setConfirmation('');
                  }}
                >
                  <option value="primary">Replace primary world (complete save)</option>
                  <option value="new">Add a named world</option>
                  {!native &&
                    Object.entries(standardDimensions).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name} only
                      </option>
                    ))}
                  {!native && <option value="custom">Custom dimension</option>}
                </select>
              </label>
              {(destination === 'new' || destination === 'custom') && (
                <label>
                  {destination === 'new' ? 'New world folder name' : 'Dimension ID'}
                  <input
                    value={destinationName}
                    onChange={(event) => {
                      setDestinationName(event.target.value);
                      setConfirmation('');
                    }}
                    placeholder={destination === 'new' ? 'survival' : 'example:moon'}
                    maxLength={destination === 'new' ? 64 : 92}
                    disabled={!!uploading}
                    required
                  />
                </label>
              )}
            </div>
          )}
          <p>
            {importingDimension
              ? 'Choose the dimension folder or a Java save containing it. For a custom dimension, a save with only Overworld terrain also works.'
              : `Choose a ${native ? 'Bedrock' : 'Java'} save containing level.dat.`}{' '}
            Folders up to 128 MiB are compressed in your browser. ZIPs can be up to 64 MiB.
          </p>
          {destination === 'new' && (
            <p>
              A named save is stored alongside the primary world. Use a compatible world manager to
              load it in game.
            </p>
          )}
          <input
            ref={picker}
            type="file"
            accept={native ? '.zip,.mcworld,application/zip' : '.zip,application/zip'}
            hidden
            onChange={(event) => void uploadWorld(event)}
          />
          <input
            ref={folderPicker}
            type="file"
            {...{ webkitdirectory: '' }}
            multiple
            hidden
            onChange={(event) => void uploadWorld(event, true)}
          />
          <div className="row-actions world-upload-actions">
            <button
              className="button outline"
              disabled={busy || !!uploading}
              onClick={() => picker.current?.click()}
            >
              <Upload size={17} />
              Choose world ZIP
            </button>
            <button
              className="button outline"
              disabled={busy || !!uploading}
              onClick={() => folderPicker.current?.click()}
            >
              <FolderOpen size={17} />
              Choose world folder
            </button>
          </div>
          {uploading && (
            <p className="row-actions" role="status">
              <LoaderCircle size={17} className="spin" />
              {uploading}
            </p>
          )}
          {stagedUpload && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void perform(async () => {
                  await api(endpoint + '/import', 'POST', {
                    uploadId: stagedUpload.id,
                    target: importTarget,
                    confirmName: confirmation,
                  });
                  open('list');
                }, 'World import queued. Its recovery checkpoint will be created first.');
              }}
            >
              <div className="notice">
                <Check size={16} />
                World ZIP uploaded · {(stagedUpload.bytes / 1048576).toFixed(1)} MiB
              </div>
              <label>
                Type “{server.name}” to{' '}
                {destination === 'new' ? 'add the world' : 'confirm replacement'}
                <input
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  autoComplete="off"
                />
              </label>
              <button
                className="button"
                disabled={locked || !validDestination || confirmation !== server.name}
              >
                <Upload size={17} />
                Back up & import
              </button>
            </form>
          )}
        </section>
      )}
      {view === 'maintenance' && selected && (
        <section className="panel">
          <h2>
            {maintenance === 'optimize' ? 'Optimize ' : 'Reset '}
            {selected.name}
          </h2>
          <p>
            {maintenance === 'optimize'
              ? 'Remove generated Java chunks with zero inhabited time. Unvisited terrain will generate again when explored. Visited chunks are preserved, and a complete recovery checkpoint is saved first.'
              : 'Remove this world folder or dimension. Minecraft regenerates it on the next start. Restore its recovery checkpoint to recover the previous terrain.'}
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void worldAction(maintenance, selected, { confirmName: confirmation });
            }}
          >
            <label>
              Type “{server.name}” to continue
              <input
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                autoComplete="off"
              />
            </label>
            <button className="button" disabled={locked || confirmation !== server.name}>
              {maintenance === 'optimize' ? <WandSparkles size={17} /> : <Trash2 size={17} />}Back
              up & {maintenance}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
