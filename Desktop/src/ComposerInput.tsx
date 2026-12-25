import { useContext, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { EditorState, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import { closeHistory, history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { deleteSelection, selectAll } from 'prosemirror-commands';
import { CommandCatalog, CommandReference } from './CommandReference';
import { commandRanges } from './command-references';
import { MessageLink } from './MessageLink';
import { composerLinkRanges, composerSessionReferences } from './composer-links';
import { SessionReferenceLabel, SessionReferenceTitles } from './SessionReferenceLabel';
import { composerDocument, composerSchema, composerSelection, composerValueSync, isComposerInputChange, selectComposer, type ComposerInputElement } from './composer-input';
import './composer-input.css';
import type { DesktopBridge, Message } from './contracts';
import { composerHistory } from './composer-history';

interface Props {
  historyMessages?: Message[];
  suggestion?: { bridge: Pick<DesktopBridge, 'promptSuggestion' | 'cancelPromptSuggestion' | 'dismissReplyPrediction'>;
    owner?: string; revision: number; turn: number };
  value: string; disabled: boolean; placeholder: string; label: string; language: 'zh' | 'en'; plainText?: boolean;
  onChange: (value: string) => void;
  onPaste: (event: ClipboardEvent<HTMLDivElement>) => void;
  onTextPaste?: (text: string, draft: string, selection: ReturnType<typeof composerSelection>) => boolean;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}
export function ComposerInput(props: Props) {
  const root = useRef<ComposerInputElement>(null);
  const view = useRef<EditorView | null>(null);
  const recall = useRef<ReturnType<typeof composerHistory> | undefined>(undefined);
  const latest = useRef(props);
  latest.current = props;
  const commands = useContext(CommandCatalog);
  const sessionTitles = useContext(SessionReferenceTitles);
  const sessionLinks = useMemo(() => sessionTitles?.size
    ? composerSessionReferences(props.value).filter(link => sessionTitles.has(link.id)) : [], [props.value, sessionTitles]);
  const [editingReference, setEditingReference] = useState<number>();
  const [atEnd, setAtEnd] = useState(true);
  const [composing, setComposing] = useState(false);
  const [focused, setFocused] = useState(false);
  const [candidate, setCandidate] = useState<{ text: string; prefix: string; scope: string }>();
  const suggestion = props.suggestion;
  const scope = suggestion?.owner && !props.disabled && atEnd && !composing
    ? JSON.stringify([suggestion.owner, suggestion.turn, suggestion.revision]) : '';
  const suffix = scope && (!props.value || focused) && candidate?.scope === scope && props.value.startsWith(candidate.prefix) && candidate.text.startsWith(props.value)
    ? candidate.text.slice(props.value.length) : '';
  const dismissed = useRef('');
  const handledRounds = useRef<number[]>([]);
  const outstanding = useRef<(() => void) | undefined>(undefined);
  // A restored or programmatically replaced draft is not a typing event.
  const editedDraft = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const bridge = suggestion?.bridge, owner = suggestion?.owner, prefix = props.value;
    if (!owner || !prefix || prefix !== editedDraft.current) editedDraft.current = undefined;
    if (!scope || !bridge || !owner || prefix.length > 512) {
      // Hide a completed follow-up during a temporary UI block. A new turn,
      // route revision or session can never display the previous scope.
      if (prefix) setCandidate(undefined);
      return;
    }
    if (prefix && !focused) return;
    if (suffix || dismissed.current === JSON.stringify([scope, prefix])) return;
    if (!prefix && suggestion?.turn && handledRounds.current.includes(suggestion.turn)) return;
    if (prefix && editedDraft.current !== prefix) { setCandidate(undefined); return; }
    dismissed.current = '';
    setCandidate(undefined);
    const id = crypto.randomUUID();
    let cancelled = false, started = false;
    const timer = window.setTimeout(() => {
      if (prefix && (editedDraft.current !== prefix || !view.current?.hasFocus())) return;
      if (root.current?.closest('.has-composer-menu') || view.current?.composing) return;
      started = true;
      void bridge.promptSuggestion(owner, prefix, id, suggestion?.turn).then(result => {
        if (!cancelled && result && !view.current?.composing && !root.current?.closest('.has-composer-menu'))
          setCandidate({ text: prefix + result, prefix, scope });
      }).catch(() => {});
    }, prefix ? 320 : 160);
    const cancel = () => {
      window.clearTimeout(timer);
      if (prefix && !cancelled && started) void bridge.cancelPromptSuggestion(id).catch(() => {});
      cancelled = true;
    };
    outstanding.current = cancel;
    return () => { cancel(); outstanding.current = undefined; };
  }, [scope, suggestion?.bridge, suggestion?.owner, props.value, suffix, props.value ? focused : false]);
  const references = useRef(sessionLinks);
  references.current = sessionLinks;
  const referenceDecorations = useMemo(() => sessionLinks.flatMap(link => {
    if (link.from === editingReference) return [];
    const element = document.createElement('span');
    element.className = 'composer-session-reference';
    element.contentEditable = 'false';
    return [{ element, link }];
  }), [editingReference, sessionLinks]);
  const updateReferenceSelection = (state: EditorState) => {
    const { start, end } = composerSelection(state);
    const link = references.current.find(link => (start > link.from && start < link.to)
      || (end > link.from && end < link.to));
    setEditingReference(link?.from);
  };
  const decorations = useMemo(() => {
    const items: Decoration[] = [];
    const portals: { element: HTMLSpanElement; content: React.ReactNode; key: string }[] = [];
    if (props.plainText) return { items, portals };
    if (suffix) {
      const ghost = document.createElement('span');
      ghost.textContent = suffix;
      ghost.className = 'composer-suggestion';
      ghost.contentEditable = 'false';
      ghost.setAttribute('aria-hidden', 'true');
      items.push(Decoration.widget(props.value.length + 1, ghost, { side: 1, ignoreSelection: true }));
    }
    for (const link of composerLinkRanges(props.value)) {
      const element = document.createElement('span');
      element.className = 'composer-inline-link-icon';
      element.contentEditable = 'false';
      portals.push({ element, content: <MessageLink href={link.href} language={props.language}>{link.href}</MessageLink>,
        key: `link:${link.from}:${link.href}` });
      items.push(Decoration.widget(link.from + 1, element, { side: -1, ignoreSelection: true, stopEvent: () => true }),
        Decoration.inline(link.from + 1, link.to + 1, { class: 'composer-inline-link-text' }));
    }
    for (const command of commandRanges(props.value, commands)) {
      const element = document.createElement('span');
      element.className = 'composer-inline-command-icon';
      element.contentEditable = 'false';
      element.setAttribute('aria-hidden', 'true');
      portals.push({ element, content: <CommandReference {...command}/>, key: `command:${command.from}:${command.name}:${command.source}` });
      items.push(Decoration.widget(command.from + 1, element, { side: -1, ignoreSelection: true }),
        Decoration.inline(command.from + 1, command.from + 2, { class: 'composer-command-slash' }),
        Decoration.inline(command.from + 2, command.to + 1, { class: 'composer-command-name' }));
    }
    return { items, portals };
  }, [props.value, props.language, props.plainText, commands, suffix]);

  useLayoutEffect(() => {
    const element = root.current!;
    const removeReference = (direction: -1 | 1) => (state: EditorState, dispatch?: EditorView['dispatch']) => {
      if (!state.selection.empty) return false;
      const { start } = composerSelection(state);
      const link = references.current.find(link => start === (direction === -1 ? link.to : link.from));
      if (!link) return false;
      dispatch?.(state.tr.delete(link.from + 1, link.to + 1));
      return true;
    };
    const editor = new EditorView({ mount: element }, {
      attributes: { spellcheck: 'false' },
      state: EditorState.create({ schema: composerSchema, doc: composerDocument(latest.current.value),
        plugins: [history(), keymap({
          'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo, 'Mod-a': selectAll,
          'Backspace': (state, dispatch) => deleteSelection(state, dispatch) || removeReference(-1)(state, dispatch),
          'Shift-Backspace': deleteSelection, 'Mod-Backspace': deleteSelection,
          'Delete': (state, dispatch) => deleteSelection(state, dispatch) || removeReference(1)(state, dispatch),
          'Mod-Delete': deleteSelection,
          'Shift-Enter': (state, dispatch) => { dispatch?.(state.tr.insertText('\n').scrollIntoView()); return true; },
        })] }),
      editable: () => !latest.current.disabled,
      dispatchTransaction(transaction) {
        editor.updateState(editor.state.apply(transaction));
        if (transaction.selectionSet || transaction.docChanged) {
          const selection = composerSelection(editor.state);
          setAtEnd(selection.start === editor.state.doc.textContent.length && selection.start === selection.end);
        }
        if (isComposerInputChange(transaction)) {
          recall.current = undefined;
          editedDraft.current = editor.state.doc.textContent;
          latest.current.onChange(editor.state.doc.textContent);
        }
        if (transaction.selectionSet) {
          if (references.current.length) updateReferenceSelection(editor.state);
          element.dispatchEvent(new Event('select', { bubbles: true }));
        }
      },
      handleDOMEvents: {
        paste(editor, event) {
          const handler = latest.current.onTextPaste;
          if (!handler || !editor.editable || event.clipboardData?.files.length) return false;
          const text = event.clipboardData?.getData('text/plain');
          // Decide before ProseMirror parses the clipboard or constructs a document.
          if (!text || !handler(text, editor.state.doc.textContent, composerSelection(editor.state))) return false;
          event.preventDefault();
          return true;
        },
      },
      handlePaste(editor, event) {
        if (event.clipboardData?.files.length) return true;
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return false;
        editor.dispatch(editor.state.tr.insertText(text.replace(/\r\n?/g, '\n')).scrollIntoView());
        return true;
      },
      handleDrop: (_editor, event) => Boolean(event.dataTransfer?.files.length),
      clipboardTextSerializer: slice => slice.content.textBetween(0, slice.content.size, ''),
    });
    view.current = editor;
    Object.defineProperties(element, {
      value: { configurable: true, get: () => editor.state.doc.textContent },
      // React restores selection through these properties after moving a focused editor.
      selectionStart: { configurable: true, get: () => composerSelection(editor.state).start,
        set: (start: number) => selectComposer(editor, start, Math.max(start, composerSelection(editor.state).end)) },
      selectionEnd: { configurable: true, get: () => composerSelection(editor.state).end,
        set: (end: number) => selectComposer(editor, Math.min(composerSelection(editor.state).start, end), end) },
      disabled: { configurable: true, get: () => latest.current.disabled },
      setSelectionRange: { configurable: true, value: (start: number, end: number, direction?: string) => selectComposer(editor, start, end, direction) },
    });
    return () => { view.current = null; editor.destroy(); };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.textContent;
    if (current !== props.value && !editor.composing) {
      recall.current = undefined;
      editor.dispatch(editor.state.tr.insertText(props.value, 1, current.length + 1)
        .setMeta(composerValueSync, true).setMeta('addToHistory', false));
    }
    const document = editor.state.doc;
    // ProseMirror consumes this array; loading-only renders reuse the memoized items.
    const set = DecorationSet.create(document, [...decorations.items, ...referenceDecorations.flatMap(({ element, link }) => [
      Decoration.inline(link.from + 1, link.to + 1, { class: 'composer-session-reference-source', 'aria-hidden': 'true' }),
      // End the reference with its widget so the caret lands after the label,
      // not inside the clipped source text.
      Decoration.widget(link.to + 1, element, { side: -1, ignoreSelection: true, stopEvent: () => true }),
    ])]);
    editor.setProps({ editable: () => !latest.current.disabled,
      decorations: state => state.doc === document ? set : DecorationSet.empty });
  }, [props.value, props.disabled, decorations, referenceDecorations]);

  return <>
    <div ref={root} className="composer-input" role="textbox" aria-multiline="true" aria-label={props.label}
      aria-disabled={props.disabled} data-placeholder={props.placeholder} data-empty={!props.value && !suffix}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setEditingReference(undefined);
        setFocused(false);
        if (props.value) outstanding.current?.();
      }}
      onPasteCapture={props.onPaste} onKeyDownCapture={event => {
        const editor = view.current;
        if (editor?.editable && props.historyMessages && event.target === event.currentTarget
          && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.defaultPrevented
          && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
          && !composing && !editor.composing && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
          && !root.current?.closest('.has-composer-menu') && editor.state.selection.empty
          && editor.state.doc.textContent === props.value) {
          const up = event.key === 'ArrowUp';
          const caret = composerSelection(editor.state).start;
          if ((up || recall.current) && (!props.value || (recall.current && caret === props.value.length)
            || editor.endOfTextblock(up ? 'up' : 'down'))) {
            const cursor = recall.current ?? composerHistory(props.historyMessages, props.value, caret);
            const next = cursor.move(up ? -1 : 1);
            if (next || recall.current) {
              event.preventDefault();
              event.stopPropagation();
              if (!next) return;
              recall.current = next.restored ? undefined : cursor;
              outstanding.current?.();
              editedDraft.current = undefined;
              setCandidate(undefined);
              const tr = closeHistory(editor.state.tr).insertText(next.text, 1, props.value.length + 1);
              editor.dispatch(tr.setSelection(TextSelection.create(tr.doc, next.caret + 1))
                .setMeta(composerValueSync, true).scrollIntoView());
              props.onChange(next.text);
              return;
            }
          }
        }
        if (editor && suffix && event.target === event.currentTarget && !event.defaultPrevented && !editor.composing
          && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.repeat
          && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
          && !root.current?.closest('.has-composer-menu') && editor.state.selection.empty
          && editor.state.doc.textContent === props.value && composerSelection(editor.state).end === props.value.length
          && (event.key === 'Tab' || event.key === 'Escape')) {
          event.preventDefault(); event.stopPropagation();
          outstanding.current?.();
          if (candidate?.prefix === '' && suggestion?.turn && suggestion.owner) {
            handledRounds.current = [...handledRounds.current.slice(-63), suggestion.turn];
            void suggestion.bridge.dismissReplyPrediction(suggestion.owner, suggestion.turn).catch(() => {});
          }
          dismissed.current = JSON.stringify([scope, event.key === 'Tab' ? props.value + suffix : props.value]);
          setCandidate(undefined);
          if (event.key === 'Tab') editor.dispatch(editor.state.tr.insertText(suffix).scrollIntoView());
          return;
        }
        if (event.target === event.currentTarget) props.onKeyDown(event);
      }}/>
    {decorations.portals.map(item => createPortal(item.content, item.element, item.key))}
    {referenceDecorations.map(({ element, link }) => createPortal(<SessionReferenceLabel id={link.id}/>, element, `session:${link.from}:${link.id}`))}
  </>;
}
