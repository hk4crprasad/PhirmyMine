import React, { useState, useEffect, useRef } from 'react';
import { Search, Download, ArrowDownToLine, AlertCircle } from 'lucide-react';
export function ConsoleOutput({
  logs,
  state,
  transport,
  serverState,
  children,
}: {
  logs: string[];
  state: string;
  transport: string;
  serverState: string;
  children?: React.ReactNode;
}) {
  const [query, setQuery] = useState(''),
    [severity, setSeverity] = useState('all'),
    [follow, setFollow] = useState(true);
  const box = useRef<HTMLPreElement>(null);
  const filtered = logs.filter(
    (line) =>
      line.toLowerCase().includes(query.toLowerCase()) &&
      (severity === 'all' || new RegExp(severity, 'i').test(line)),
  );
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [logs, query, severity, follow]);
  const problems = [
    [
      /outofmemory|out of memory|cannot allocate memory/i,
      'The server ran out of memory. Reduce mods/plugins or choose a smaller modpack.',
    ],
    [
      /missing.*depend|incompatible mod|mod resolution/i,
      'Some installed content is incompatible or missing a dependency. Check the lines below.',
    ],
    [
      /disk quota exceeded|no space left/i,
      'Server storage is full. Stop the server and remove unused data.',
    ],
  ] as const;
  return (
    <section className="panel">
      <h2>Live console</h2>
      <div className="console-toolbar">
        <p>Startup, game output and recent history in one place. Latest 300 lines.</p>
        <span className={'console-connection ' + state} role="status">
          <i className="dot" />
          {state === 'connected'
            ? 'Live · ' + (transport === 'websocket' ? 'WebSocket' : 'Event stream')
            : transport === 'polling'
              ? 'Recent logs · reconnecting'
              : state === 'connecting'
                ? 'Connecting…'
                : 'Reconnecting…'}
        </span>
      </div>
      {problems
        .filter(([pattern]) => pattern.test(logs.join('\n')))
        .map(([, text]) => (
          <div className="notice" key={text}>
            <AlertCircle size={17} />
            {text}
          </div>
        ))}
      <div className="console-controls">
        <label className="console-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search console logs"
            placeholder="Search console logs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Console log level"
          value={severity}
          onChange={(e) => setSeverity(e.target.value)}
        >
          <option value="all">All output</option>
          <option value="warn">Warnings</option>
          <option value="error|fatal|exception">Errors</option>
        </select>
        <button
          className={'button outline ' + (follow ? 'selected' : '')}
          aria-pressed={follow}
          onClick={() => setFollow(!follow)}
        >
          <ArrowDownToLine size={16} />
          {follow ? 'Following' : 'Follow output'}
        </button>
        <button
          className="button outline"
          onClick={() => {
            const url = URL.createObjectURL(
              new Blob([logs.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }),
            );
            const link = document.createElement('a');
            link.href = url;
            link.download = 'phirmy-console.log';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}
          disabled={!logs.length}
        >
          <Download size={16} />
          Download logs
        </button>
      </div>
      <pre
        ref={box}
        className="console"
        aria-label="Server console"
        tabIndex={0}
        onScroll={(e) => {
          const target = e.currentTarget;
          if (target.scrollHeight - target.scrollTop - target.clientHeight > 70) setFollow(false);
        }}
      >
        {filtered.length
          ? filtered.join('\n')
          : logs.length
            ? 'No log lines match these filters.'
            : serverState === 'offline'
              ? 'Your world is offline. Its recent output will appear here when available.'
              : 'Fetching startup and recent server output…'}
      </pre>
      {children}
    </section>
  );
}
