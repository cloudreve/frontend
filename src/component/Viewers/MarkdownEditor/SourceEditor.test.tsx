import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import React, { createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import SourceEditor, { type SourceEditorHandle } from "./SourceEditor.tsx";

let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("retains source selection across synchronization, exposes fresh text and handles save and readonly", async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const ref = createRef<SourceEditorHandle>();
  const onChange = vi.fn();
  const onSave = vi.fn();
  const render = (value: string, readOnly = false) =>
    root.render(
      <SourceEditor ref={ref} value={value} readOnly={readOnly} darkMode={false} onChange={onChange} onSave={onSave} />,
    );
  await act(async () => render("Original"));
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  act(() => view.dispatch({ selection: { anchor: 3 } }));
  await act(async () => render("Original plus"));
  expect(view.state.selection.main.head).toBe(3);
  expect(onChange).not.toHaveBeenCalled();
  act(() => {
    view.dispatch({ changes: { from: 0, insert: "Fresh " } });
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(ref.current?.getMarkdown()).toBe("Fresh Original plus");
  expect(onChange).toHaveBeenCalledExactlyOnceWith("Fresh Original plus");
  expect(onSave).toHaveBeenCalledOnce();
  await act(async () => render("Readonly", true));
  expect(view.state.facet(EditorState.readOnly)).toBe(true);
  expect(view.contentDOM.getAttribute("contenteditable")).toBe("false");
  act(() => ref.current?.insertMarkdown("not allowed"));
  expect(ref.current?.getMarkdown()).toBe("Readonly");
});
