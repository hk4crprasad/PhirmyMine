import { useState, type ReactNode } from 'react';
import {
  advancedProperties,
  managedProperties,
  supportsAdvancedProperty,
} from '../server/property-fields.ts';

export function availableProperties(
  version: string,
  settings: Record<string, unknown>,
  native: boolean,
) {
  return native
    ? []
    : Object.entries(advancedProperties).filter(([key]) =>
        supportsAdvancedProperty(key, version, settings),
      );
}

export function serializeProperties(entries: [string, unknown][], native: boolean) {
  return entries
    .map(([key, value]) => {
      const text = String(value);
      const encoded = native
        ? text
        : text
            .replace(/\\/g, '\\\\')
            .replace(/^ /, '\\ ')
            .replace(
              /[^\x20-\x7e]/g,
              (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
            );
      return key + '=' + encoded;
    })
    .join('\n');
}

export function parsePropertyEdits(
  input: string,
  known: Map<string, { key: string; value: unknown }>,
  native: boolean,
) {
  const edits: [string, unknown][] = [];
  const seen = new Set<string>();
  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const line = raw.trimStart();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const match = /^([a-z][a-z0-9.-]*)\s*=(.*)$/.exec(line);
    if (!match) throw new Error(`Line ${index + 1} must contain one key=value pair.`);
    const [, name, encoded] = match;
    const field = known.get(name);
    if (!field) {
      const reason = Object.hasOwn(managedProperties, name)
        ? managedProperties[name]
        : 'Unavailable for this server';
      throw new Error(`Line ${index + 1} · ${name}. ${reason}.`);
    }
    if (seen.has(name)) throw new Error(`Line ${index + 1} repeats ${name}.`);
    seen.add(name);
    let value: unknown = native
      ? encoded
      : encoded.replace(
          /\\(u[0-9a-fA-F]{4}|[\\ :=#!])|\\/g,
          (whole, escape: string | undefined) => {
            if (!escape)
              throw new Error(
                `Line ${index + 1} contains an invalid escape. Use \\\\ for a literal backslash.`,
              );
            return escape.startsWith('u')
              ? String.fromCharCode(parseInt(escape.slice(1), 16))
              : escape;
          },
        );
    if (typeof field.value === 'boolean') {
      if (value !== 'true' && value !== 'false') throw new Error(`${name} needs true or false.`);
      value = value === 'true';
    } else if (typeof field.value === 'number') {
      if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)))
        throw new Error(`${name} needs a whole number.`);
      value = Number(value);
    }
    if (value !== field.value) edits.push([field.key, value]);
  }
  return Object.fromEntries(edits);
}

export function PropertySwitch({
  checked,
  label,
  hint,
  onChange,
}: {
  checked: boolean;
  label: ReactNode;
  hint?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="property-switch">
      <span className="property-switch-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span className="property-switch-control">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="property-switch-track" aria-hidden="true" />
        <span className="property-switch-state" aria-hidden="true">
          {checked ? 'On' : 'Off'}
        </span>
      </span>
    </label>
  );
}

export function AdvancedProperties({
  fields,
  draft,
  update,
  version,
}: {
  fields: ReturnType<typeof availableProperties>;
  draft: Record<string, unknown>;
  update: (key: string, value: unknown) => void;
  version: string;
}) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const matches = (value: string) => value.toLowerCase().includes(term);
  const groups = new Map<string, ReactNode[]>();
  for (const [key, field] of fields) {
    if (![key, field.label, field.group].some(matches)) continue;
    const value = draft[key] ?? field.default;
    const label = (
      <>
        {field.label} <code>{key}</code>
      </>
    );
    const control =
      field.kind === 'boolean' ? (
        <PropertySwitch
          key={key}
          label={label}
          checked={value === true}
          onChange={(checked) => update(key, checked)}
        />
      ) : (
        <label key={key}>
          {label}
          {field.kind === 'choice' ? (
            <select value={String(value)} onChange={(event) => update(key, event.target.value)}>
              {field.options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          ) : field.kind === 'integer' ? (
            <input
              type="number"
              min={field.min}
              max={field.max}
              required
              value={String(value)}
              onChange={(event) =>
                update(key, event.target.value === '' ? '' : event.target.valueAsNumber)
              }
            />
          ) : (
            <input
              value={String(value)}
              maxLength={field.limit}
              onChange={(event) => update(key, event.target.value)}
            />
          )}
        </label>
      );
    const group = groups.get(field.group) ?? [];
    group.push(control);
    groups.set(field.group, group);
  }
  const unavailable = Object.entries(advancedProperties)
    .filter(
      ([key, field]) =>
        !fields.some(([available]) => available === key) && matches(key + ' ' + field.label),
    )
    .map(([key, field]) => [
      key,
      field.since
        ? 'Requires Java ' + field.since + ' or a compatible snapshot'
        : 'Unavailable for this edition',
    ]);
  const managed = Object.entries(managedProperties).filter(([key, reason]) =>
    matches(key + ' ' + reason),
  );
  return (
    <details className="properties-preview advanced-properties">
      <summary>Advanced Java properties</summary>
      <label>
        Find a property
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by name or setting"
        />
      </label>
      <p>Options for Minecraft {version}. Some settings apply to newly generated chunks.</p>
      {[...groups.entries()].map(([group, controls]) => (
        <section key={group} className="advanced-group">
          <h3>{group}</h3>
          <div className="property-grid">{controls}</div>
        </section>
      ))}
      {!groups.size && !unavailable.length && !managed.length && <p>No matching properties.</p>}
      {(managed.length > 0 || unavailable.length > 0) && (
        <details className="properties-preview managed-properties" open={term ? true : undefined}>
          <summary>Managed and version-specific properties</summary>
          <dl>
            {[...managed, ...unavailable]
              .sort(([left], [right]) => left.localeCompare(right))
              .map(([key, reason]) => (
                <div key={key}>
                  <dt>
                    <code>{key}</code>
                  </dt>
                  <dd>{reason}</dd>
                </div>
              ))}
          </dl>
        </details>
      )}
    </details>
  );
}
