import { ArrowDownRight, ArrowUpRight, Headphones, Plus, Server as ServerIcon } from 'lucide-react';
import { RuntimeArt } from './runtime-card.tsx';

type World = {
  id: string;
  name: string;
  state: string;
  error: string | null;
  address?: { hostname: string; state: string };
  isOwner?: boolean;
  runtime: { software: string; version: string };
  targetSoftware?: { name: string; version: string } | null;
  queuePosition: number | null;
  operation: { kind: string; status: string } | null;
};

export function worldStatus(world: World) {
  if (world.error) return 'Needs attention';
  if (world.operation?.status === 'pending' && world.queuePosition) {
    return world.operation.kind === 'provision' ? 'Queued for setup' : 'Queued';
  }
  if (world.operation?.kind === 'provision') return 'Preparing';
  if (world.operation?.kind === 'software') return 'Installing software';
  return world.state[0].toUpperCase() + world.state.slice(1);
}

export function AccountOverview({
  user,
  worlds,
  onCreate,
  onOpen,
}: {
  user: { name: string; email: string };
  worlds: World[];
  onCreate: () => void;
  onOpen: (id: string) => void;
}) {
  const own = worlds.filter((world) => world.isOwner !== false);
  const canCreate = own.length === 0;
  const stats = [
    { label: 'Your servers', value: own.length, icon: 'vanilla' },
    {
      label: 'Online now',
      value: worlds.filter((world) => world.state === 'running').length,
      icon: 'purpur',
    },
    { label: 'Shared with you', value: worlds.length - own.length, icon: 'crossplay' },
  ];
  return (
    <section className="account-overview">
      <div className="account-title">
        <p className="eyebrow">PHIRMY MINE / CLIENT AREA</p>
        <h1>Dashboard</h1>
        <p>Manage your servers and pick up where you left off.</p>
      </div>
      <div className="account-grid">
        <aside className="account-rail">
          <section className="account-profile">
            <div className="account-avatar">{user.name.slice(0, 1).toUpperCase()}</div>
            <strong>{user.name}</strong>
            <p>{user.email}</p>
            <span className="account-tier">Invite beta</span>
          </section>
          <section className="account-support">
            <Headphones size={22} aria-hidden="true" />
            <h2>Need a hand?</h2>
            <p>Ask us about setup, access, or a server that needs attention.</p>
            <a href="mailto:support@phirmy.com">
              Contact support <ArrowUpRight size={15} />
            </a>
          </section>
        </aside>
        <div className="account-worlds">
          <section className="account-welcome">
            <div>
              <p className="eyebrow">YOUR MINECRAFT HOSTING</p>
              <h2>Welcome, {user.name.trim().split(/\s+/)[0]}.</h2>
              <p>
                {canCreate
                  ? 'Choose your address and software to set up your first server.'
                  : 'Your servers and shared worlds are ready to manage.'}
              </p>
              {canCreate ? (
                <button className="button" onClick={onCreate}>
                  <Plus size={17} /> Create server
                </button>
              ) : (
                <a className="button" href="#account-servers">
                  View servers <ArrowDownRight size={16} />
                </a>
              )}
            </div>
          </section>
          <div className="account-stats">
            {stats.map((stat) => (
              <div key={stat.label} className="account-stat">
                <div>
                  <strong>{stat.value}</strong>
                  <span>{stat.label}</span>
                </div>
                <RuntimeArt id={stat.icon} />
              </div>
            ))}
          </div>
          <section className="account-servers" id="account-servers">
            <header>
              <h2>Servers</h2>
              <span>
                {worlds.length} {worlds.length === 1 ? 'server' : 'servers'}
              </span>
            </header>
            {worlds.length ? (
              <ul>
                {worlds.map((world) => (
                  <li key={world.id}>
                    <RuntimeArt id={world.runtime.software} />
                    <div className="account-server-name">
                      <strong>{world.name}</strong>
                      <small>
                        {world.address?.hostname || 'Address setup pending'}
                        {world.isOwner === false ? ' · Shared' : ''}
                      </small>
                    </div>
                    <span className={'account-server-state ' + world.state}>
                      {worldStatus(world)}
                      {world.queuePosition ? ' · #' + world.queuePosition : ''}
                    </span>
                    <button
                      type="button"
                      className="account-open"
                      onClick={() => onOpen(world.id)}
                      aria-label={'Manage ' + world.name}
                    >
                      Manage <ArrowUpRight size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="account-empty">
                <ServerIcon size={24} aria-hidden="true" />
                <h3>No servers yet</h3>
                <p>Your Minecraft servers will appear here.</p>
              </div>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
