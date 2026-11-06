import React, { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Box, RotateCcw, Save, Signal } from 'lucide-react';

const colors = {
  '0': ['Black', '#000000'],
  '1': ['Dark blue', '#0000aa'],
  '2': ['Dark green', '#00aa00'],
  '3': ['Dark aqua', '#00aaaa'],
  '4': ['Dark red', '#aa0000'],
  '5': ['Dark purple', '#aa00aa'],
  '6': ['Gold', '#ffaa00'],
  '7': ['Gray', '#aaaaaa'],
  '8': ['Dark gray', '#555555'],
  '9': ['Blue', '#5555ff'],
  a: ['Green', '#55ff55'],
  b: ['Aqua', '#55ffff'],
  c: ['Red', '#ff5555'],
  d: ['Light purple', '#ff55ff'],
  e: ['Yellow', '#ffff55'],
  f: ['White', '#ffffff'],
} as const;
const styles = [
  ['l', 'Bold'],
  ['o', 'Italic'],
  ['n', 'Underline'],
  ['m', 'Strikethrough'],
  ['r', 'Reset formatting'],
];
const limit = 80;

function formatPreview(value: string) {
  let format: CSSProperties = {};
  return value.split(/§([0-9a-fk-or])/gi).map((part, index) => {
    if (index % 2 === 0) {
      return (
        part && (
          <span key={index} style={format}>
            {part}
          </span>
        )
      );
    }
    const code = part.toLowerCase();
    const color = colors[code as keyof typeof colors]?.[1];
    if (color || code === 'r') format = color ? { color } : {};
    if (code === 'l') format = { ...format, fontWeight: 'bold' };
    if (code === 'o') format = { ...format, fontStyle: 'italic' };
    if (code === 'n' || code === 'm') {
      const line = code === 'n' ? 'underline' : 'line-through';
      const previous = format.textDecorationLine;
      format = {
        ...format,
        textDecorationLine: previous && previous !== line ? previous + ' ' + line : line,
      };
    }
    return null;
  });
}

const presets = [
  ['Welcome', '§d§lWelcome! §r§7Make yourself at home.'],
  ['Survival', '§a§lSurvival §r§7· Build, explore, repeat'],
  ['Creative', '§b§lCreative §r§7· Make something together'],
];

export function MotdPage({
  name,
  saved,
  native,
  maxPlayers,
  offline,
  busy,
  onSave,
}: {
  name: string;
  saved: string;
  native: boolean;
  maxPlayers: number;
  offline: boolean;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const input = useRef<HTMLInputElement>(null);
  function insertCode(code: string) {
    const start = input.current?.selectionStart ?? value.length;
    const end = input.current?.selectionEnd ?? start;
    const reset = end > start ? '§r' : '';
    const next =
      value.slice(0, start) + '§' + code + value.slice(start, end) + reset + value.slice(end);
    if (next.length > limit) return;
    setValue(next);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(end + 2, end + 2);
    });
  }
  const codeButtonsDisabled = value.length > limit - 2;
  return (
    <section className="panel motd-page">
      <p className="eyebrow">MULTIPLAYER SERVER LIST</p>
      <h2>{native ? 'Bedrock server name' : 'MOTD editor'}</h2>
      <p>
        {native
          ? 'Name your world in the Bedrock server list.'
          : 'Write the welcome message players see when they browse their Minecraft servers.'}
      </p>
      <div className="motd-layout">
        <form
          className="motd-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (offline && !busy && value.trim() && value !== saved) onSave(value);
          }}
        >
          <label htmlFor="motd-message">
            {native ? 'Server name' : 'Welcome message'}
            <code>{native ? 'server-name' : 'motd'}</code>
          </label>
          <input
            id="motd-message"
            ref={input}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            maxLength={limit}
            required
            aria-describedby="motd-length"
          />
          <small id="motd-length">
            {value.length} / {limit}
            {!native && ' · Formatting codes count toward the limit'}
          </small>
          {!native && (
            <>
              <p className="motd-format-hint">
                Select text to style it, or add a code at the cursor.
              </p>
              <div className="motd-tools" role="group" aria-label="MOTD colours">
                {Object.entries(colors).map(([code, [label, color]]) => (
                  <button
                    key={code}
                    type="button"
                    className="motd-swatch"
                    style={{ '--swatch': color } as CSSProperties}
                    title={label}
                    aria-label={label}
                    disabled={codeButtonsDisabled}
                    onClick={() => insertCode(code)}
                  />
                ))}
              </div>
              <div className="motd-tools" role="group" aria-label="MOTD styles">
                {styles.map(([code, label]) => (
                  <button
                    key={code}
                    type="button"
                    className="button outline motd-format"
                    disabled={codeButtonsDisabled}
                    onClick={() => insertCode(code)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="motd-presets">
                <small>START WITH A PRESET</small>
                <div className="motd-tools">
                  {presets.map(([label, message]) => (
                    <button
                      key={label}
                      type="button"
                      className="button outline motd-format"
                      onClick={() => setValue(message)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          <div className="motd-actions">
            <button
              className="button"
              disabled={!offline || busy || value === saved || !value.trim()}
            >
              <Save size={16} aria-hidden="true" /> {busy ? 'Saving…' : 'Save message'}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={value === saved}
              onClick={() => setValue(saved)}
            >
              <RotateCcw size={15} aria-hidden="true" /> Restore saved
            </button>
          </div>
          <small>
            {offline
              ? 'Saved changes appear on the next start.'
              : 'Stop the server to save your draft.'}
          </small>
        </form>
        <aside className="motd-preview" aria-label="Minecraft server list preview">
          <small>LIVE PREVIEW · {native ? 'BEDROCK' : 'JAVA'}</small>
          <div className="motd-server-row">
            <span className="motd-server-icon">
              <Box size={26} aria-hidden="true" />
            </span>
            <div className="motd-server-copy">
              <strong>{native ? value || 'Your server name' : name}</strong>
              {!native && (
                <div className="motd-text">{formatPreview(value || 'Your welcome message')}</div>
              )}
            </div>
            <div className="motd-ping" aria-hidden="true">
              <span>0/{maxPlayers}</span>
              <Signal size={15} />
            </div>
          </div>
          <p>
            Sample multiplayer entry. Players may see a different name or icon in their own server
            list.
          </p>
        </aside>
      </div>
    </section>
  );
}
