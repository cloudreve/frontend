import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorState, Prec, Transaction } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { Box } from "@mui/material";
import { basicSetup } from "codemirror";
import React, { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export interface SourceEditorHandle {
  getMarkdown: () => string;
  insertMarkdown: (markdown: string) => void;
}

interface SourceEditorProps {
  value: string;
  readOnly: boolean;
  darkMode: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
}

const SourceEditor = forwardRef<SourceEditorHandle, SourceEditorProps>((props, ref) => {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const theme = useRef(new Compartment());
  const permission = useRef(new Compartment());
  const applying = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      getMarkdown: () => view.current?.state.doc.toString() ?? latest.current.value,
      insertMarkdown: (text) => {
        if (!view.current || latest.current.readOnly) return;
        view.current.dispatch(view.current.state.replaceSelection(text));
        view.current.focus();
      },
    }),
    [],
  );

  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          basicSetup,
          markdown({ base: markdownLanguage }),
          EditorView.lineWrapping,
          EditorView.theme({
            "&": { height: "100%", backgroundColor: "transparent" },
            ".cm-scroller": { overflow: "auto" },
            ".cm-content": { minHeight: "100%", padding: "16px 0" },
          }),
          theme.current.of(latest.current.darkMode ? oneDark : []),
          permission.current.of([
            EditorState.readOnly.of(latest.current.readOnly),
            EditorView.editable.of(!latest.current.readOnly),
          ]),
          Prec.highest(
            keymap.of([
              {
                key: "Mod-s",
                run: () => {
                  latest.current.onSave();
                  return true;
                },
              },
            ]),
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !applying.current) latest.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const previous = editor.state.doc.toString();
    if (previous === props.value) return;
    // Apply only the changed span so synchronization preserves the source cursor and undo history.
    let from = 0;
    let oldEnd = previous.length;
    let newEnd = props.value.length;
    while (from < oldEnd && from < newEnd && previous[from] === props.value[from]) from++;
    while (oldEnd > from && newEnd > from && previous[oldEnd - 1] === props.value[newEnd - 1]) {
      oldEnd--;
      newEnd--;
    }
    applying.current = true;
    try {
      editor.dispatch({
        changes: { from, to: oldEnd, insert: props.value.slice(from, newEnd) },
        annotations: Transaction.addToHistory.of(false),
      });
    } finally {
      applying.current = false;
    }
  }, [props.value]);

  useEffect(() => {
    view.current?.dispatch({
      effects: [
        theme.current.reconfigure(props.darkMode ? oneDark : []),
        permission.current.reconfigure([
          EditorState.readOnly.of(props.readOnly),
          EditorView.editable.of(!props.readOnly),
        ]),
      ],
    });
  }, [props.readOnly, props.darkMode]);

  return <Box ref={host} className="markdown-source" sx={{ height: "100%", minHeight: 0, minWidth: 0 }} />;
});

SourceEditor.displayName = "MarkdownSourceEditor";
export default SourceEditor;
