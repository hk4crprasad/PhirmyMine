import { Check } from 'lucide-react';

export type RuntimeOption = { id: string; name: string; description: string };

export function RuntimeArt({ id, className }: { id: string; className?: string }) {
  return (
    <svg className={className || 'runtime-art'} viewBox="0 0 80 80" aria-hidden="true">
      <use href={'/art/runtime.svg#' + id} />
    </svg>
  );
}

export function RuntimeCard({
  option,
  selected,
  onSelect,
}: {
  option: RuntimeOption;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={'software-choice illustrated-choice' + (selected ? ' selected' : '')}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <div className="runtime-card-text">
        <strong>{option.name}</strong>
        <small>{option.description}</small>
      </div>
      <RuntimeArt id={option.id} />
      {selected && (
        <span className="runtime-check">
          <Check size={14} aria-hidden="true" />
        </span>
      )}
    </button>
  );
}
