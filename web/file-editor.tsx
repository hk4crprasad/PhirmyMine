import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { xml } from '@codemirror/lang-xml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import { tags } from '@lezer/highlight';

export function fileLanguage(path: string) {
  const extension = path.toLowerCase().split('.').pop();
  switch (extension) {
    case 'yml':
    case 'yaml':
      return { label: 'YAML', support: yaml() };
    case 'json':
    case 'mcmeta':
      return { label: 'JSON', support: json() };
    case 'json5':
    case 'jsonc':
    case 'snbt':
      return { label: extension.toUpperCase(), support: json() };
    case 'xml':
      return { label: 'XML', support: xml() };
    case 'toml':
      return { label: 'TOML', support: StreamLanguage.define(toml) };
    case 'properties':
    case 'cfg':
    case 'conf':
    case 'lang':
    case 'ini':
      return { label: 'Key–value', support: StreamLanguage.define(properties) };
    default:
      return { label: 'Plain text', support: [] };
  }
}
const theme = EditorView.theme(
  {
    '&': {
      background: '#15121f',
      color: '#f2eafd',
      fontSize: '13px',
    },
    '&.cm-focused': { outline: '2px solid #ad97ee', outlineOffset: '-2px' },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      minHeight: '300px',
      maxHeight: 'min(58vh, 570px)',
    },
    '.cm-content': { padding: '12px 0', caretColor: '#f6ebff' },
    '.cm-line': { paddingLeft: '10px', paddingRight: '12px', lineHeight: '1.6' },
    '.cm-gutters': { background: '#201a30', color: '#b9add0', borderRight: '1px solid #352c49' },
    '.cm-gutterElement': { lineHeight: '1.6' },
    '.cm-activeLine, .cm-activeLineGutter': { background: '#2c2342' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
      background: '#55427c',
    },
    '.cm-foldPlaceholder': { background: '#342752', color: '#decaff', borderColor: '#5c4784' },
    '.cm-panels': { background: '#241d35', color: '#f2eafd' },
    '.cm-panels input, .cm-panels button': { margin: '3px 4px', color: '#f2eafd' },
    '.cm-panels .cm-textfield, .cm-panels .cm-button': {
      background: '#171221',
      border: '1px solid #685689',
    },
  },
  { dark: true },
);
const colors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.propertyName, tags.attributeName], color: '#d1b4ff' },
    { tag: [tags.string, tags.attributeValue], color: '#a9daa9' },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#f1bd83' },
    { tag: [tags.comment, tags.lineComment], color: '#aa9dbc', fontStyle: 'italic' },
    { tag: [tags.tagName, tags.keyword, tags.heading], color: '#86d8e7' },
    { tag: [tags.bracket, tags.separator], color: '#cbbde1' },
  ]),
);
export default function FileEditor({
  path,
  initialValue,
  readOnly,
  onChange,
  onSave,
}: {
  path: string;
  initialValue: string;
  readOnly: boolean;
  onChange: (content: string) => void;
  onSave: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const callbacks = useRef({ onChange, onSave });
  const editable = useRef(new Compartment());
  callbacks.current = { onChange, onSave };

  useEffect(() => {
    if (!root.current) return;
    const editor = new EditorView({
      parent: root.current,
      state: EditorState.create({
        doc: initialValue,
        extensions: [
          basicSetup,
          fileLanguage(path).support,
          theme,
          colors,
          EditorView.contentAttributes.of({
            'aria-label': 'Configuration file contents',
            spellcheck: 'false',
          }),
          editable.current.of([]),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                callbacks.current.onSave();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [path, initialValue]);

  useEffect(() => {
    view.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [path, initialValue, readOnly]);

  return <div className="config-code-editor" ref={root} />;
}
