import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Cpu,
  Globe,
  HardDrive,
  LoaderCircle,
  MemoryStick,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { RuntimeArt, RuntimeCard, type RuntimeOption } from './runtime-card.tsx';
import { GAME_MEMORY_MIB } from '../server/limits.ts';

type Props = {
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  perform: (job: () => Promise<any>, message?: string) => Promise<void>;
  busy: boolean;
  maintenance: boolean;
  onCreated: (id: string) => void;
};
type Availability = {
  slug: string;
  state: 'checking' | 'available' | 'taken' | 'error';
};

export function CreateServerForm({ api, perform, busy, maintenance, onCreated }: Props) {
  const [name, setName] = useState(''),
    [slug, setSlug] = useState(''),
    [eula, setEula] = useState(false),
    [availability, setAvailability] = useState<Availability | null>(null),
    [checkVersion, setCheckVersion] = useState(0),
    [options, setOptions] = useState<RuntimeOption[]>([]),
    [software, setSoftware] = useState('crossplay'),
    [versions, setVersions] = useState<string[]>([]),
    [version, setVersion] = useState(''),
    [builds, setBuilds] = useState<{ id: string; label: string; stable?: boolean }[]>([]),
    [build, setBuild] = useState(''),
    [catalogError, setCatalogError] = useState(''),
    [catalogRetry, setCatalogRetry] = useState(0);
  const selected = options.find((option) => option.id === software);
  useEffect(() => {
    let active = true;
    api('/v1/catalog/software')
      .then((result) => active && setOptions(result.software))
      .catch((error) => active && setCatalogError(error.message));
    return () => {
      active = false;
    };
  }, [api, catalogRetry]);
  useEffect(() => {
    let active = true;
    setCatalogError('');
    api('/v1/catalog/' + software + '/versions')
      .then((result) => {
        if (!active) return;
        setVersions(result.versions);
        setVersion(result.versions[0] || '');
        if (!result.versions.length)
          setCatalogError('No Minecraft versions are available for this software.');
      })
      .catch((error) => active && setCatalogError(error.message));
    return () => {
      active = false;
    };
  }, [api, software, catalogRetry]);
  useEffect(() => {
    if (!version) return;
    let active = true;
    api('/v1/catalog/' + software + '/' + encodeURIComponent(version) + '/builds')
      .then((result) => {
        if (!active) return;
        setBuilds(result.builds);
        setBuild(
          result.builds.find((item: { stable?: boolean }) => item.stable !== false)?.id ||
            result.builds[0]?.id ||
            '',
        );
        if (!result.builds.length)
          setCatalogError('No builds are available for this Minecraft version.');
      })
      .catch((error) => active && setCatalogError(error.message));
    return () => {
      active = false;
    };
  }, [api, software, version, catalogRetry]);
  function chooseSoftware(id: string) {
    if (id === software) return;
    setVersions([]);
    setVersion('');
    setBuilds([]);
    setBuild('');
    setSoftware(id);
  }
  const valid = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(slug);
  const state = availability?.slug === slug ? availability.state : 'checking';
  const canSubmit = !!(
    selected &&
    version &&
    build &&
    !catalogError &&
    valid &&
    state === 'available' &&
    eula &&
    !busy &&
    !maintenance &&
    name.trim().length >= 3
  );
  useEffect(() => {
    if (!valid) return;
    let active = true;
    const timer = setTimeout(() => {
      setAvailability({ slug, state: 'checking' });
      api('/v1/addresses/availability?' + new URLSearchParams({ slug }))
        .then((result) => {
          if (active) setAvailability({ slug, state: result.available ? 'available' : 'taken' });
        })
        .catch((error) => {
          if (active) setAvailability({ slug, state: error.status === 400 ? 'taken' : 'error' });
        });
    }, 400);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [slug, valid, checkVersion, api]);
  const hint = !slug
    ? 'Choose the name your friends will use to join.'
    : !valid
      ? 'Use 3–32 letters, numbers or hyphens. Start and end with a letter or number.'
      : state === 'available'
        ? 'Available. This address will be yours when you create your world.'
        : state === 'taken'
          ? 'This name is taken or reserved. Try another one.'
          : state === 'error'
            ? 'Could not check this name. Try again.'
            : 'Checking availability…';
  return (
    <form
      className="create-server-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSubmit) return;
        void perform(async () => {
          try {
            const result = await api('/v1/servers', 'POST', {
              name,
              addressSlug: slug,
              acceptEula: eula,
              software: { id: software, version, build },
            });
            onCreated(result.id);
          } catch (error) {
            setAvailability(null);
            setCheckVersion((version) => version + 1);
            throw error;
          }
        }, 'Your world and its address are being prepared.');
      }}
    >
      <div className="configure-fields">
        <section className="configure-banner">
          <p className="eyebrow">MINECRAFT HOSTING</p>
          <h2>Free beta server</h2>
          <ul>
            <li>
              <MemoryStick size={16} /> {GAME_MEMORY_MIB / 1024} GiB RAM limit
            </li>
            <li>
              <Cpu size={16} /> 1 vCPU
            </li>
            <li>
              <HardDrive size={16} /> 2 GiB disk
            </li>
            <li>
              <Users size={16} /> Up to 6 players
            </li>
          </ul>
        </section>
        <label htmlFor="create-address">Your server address</label>
        <div className="address-input create-address-input">
          <Globe size={20} aria-hidden="true" />
          <input
            id="create-address"
            placeholder="your-name"
            value={slug}
            onChange={(event) => setSlug(event.target.value.toLowerCase())}
            minLength={3}
            maxLength={32}
            pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="create-address-hint"
            aria-invalid={!!slug && (!valid || state === 'taken')}
            required
          />
          <span>.mc.phirmy.com</span>
        </div>
        <div
          id="create-address-hint"
          className={'address-availability ' + (valid ? state : '')}
          role="status"
          aria-live="polite"
        >
          {valid && state === 'checking' ? (
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
          ) : valid && state === 'available' ? (
            <Check size={15} aria-hidden="true" />
          ) : slug && (!valid || state === 'taken') ? (
            <X size={15} aria-hidden="true" />
          ) : null}
          <span>{hint}</span>
          {valid && state === 'error' && (
            <button
              type="button"
              className="text-button"
              onClick={() => setCheckVersion((version) => version + 1)}
            >
              <RefreshCw size={14} /> Retry
            </button>
          )}
        </div>
        {valid && (
          <p className="create-address-preview">
            Friends will join at <strong>{slug}.mc.phirmy.com</strong>
          </p>
        )}
        <label htmlFor="create-world-name">World name</label>
        <input
          id="create-world-name"
          placeholder="The slightly crooked cottage"
          value={name}
          onChange={(event) => setName(event.target.value)}
          minLength={3}
          maxLength={40}
          required
        />
        <p className="create-name-hint">
          A display name for your world. It can be different from your address.
        </p>
        <section className="configure-software">
          <h2>Server software</h2>
          <p>Choose the edition or loader your players will use.</p>
          <div className="software-grid">
            {options.map((option) => (
              <RuntimeCard
                key={option.id}
                option={option}
                selected={software === option.id}
                onSelect={() => chooseSoftware(option.id)}
              />
            ))}
          </div>
          {catalogError && (
            <p className="notice error" role="alert">
              {catalogError}{' '}
              <button
                type="button"
                className="text-button"
                onClick={() => setCatalogRetry((count) => count + 1)}
              >
                Retry catalog
              </button>
            </p>
          )}
          {!catalogError && (!version || !build) && (
            <p role="status">Loading available versions and builds…</p>
          )}
          <div className="configure-versions">
            <label>
              Minecraft version
              <select
                value={version}
                disabled={!versions.length}
                onChange={(event) => {
                  setBuild('');
                  setBuilds([]);
                  setCatalogError('');
                  setVersion(event.target.value);
                }}
              >
                {versions.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              Build / loader
              <select
                value={build}
                disabled={!builds.length}
                onChange={(event) => setBuild(event.target.value)}
              >
                {builds.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
      </div>
      <aside className="configure-summary">
        <RuntimeArt id={software} />
        <h2>Setup summary</h2>
        <dl>
          <div>
            <dt>Hosting</dt>
            <dd>Free beta</dd>
          </div>
          <div>
            <dt>World</dt>
            <dd>{name.trim() || 'Choose a name'}</dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>{valid ? slug + '.mc.phirmy.com' : 'Choose an address'}</dd>
          </div>
          <div>
            <dt>Software</dt>
            <dd>{selected?.name || 'Loading…'}</dd>
          </div>
          <div>
            <dt>Version</dt>
            <dd>{version || '—'}</dd>
          </div>
        </dl>
        <p>
          Your server will appear in the dashboard as soon as the request is saved. Software
          installations and starts use the shared queue.
        </p>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={eula}
            onChange={(event) => setEula(event.target.checked)}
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
        <button className="button" disabled={!canSubmit}>
          {busy ? 'Preparing your world…' : 'Create my world'}
          <ArrowUpRight size={15} aria-hidden="true" />
        </button>
      </aside>
    </form>
  );
}
