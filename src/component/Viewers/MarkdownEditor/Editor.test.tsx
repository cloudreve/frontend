import { EditorView as CodeMirror } from "@codemirror/view";
import type { CrepeBuilder } from "@milkdown/crepe/builder";
import { EditorStatus, editorViewCtx } from "@milkdown/kit/core";
import { TextSelection } from "@milkdown/kit/prose/state";
import React, { createRef, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import MarkdownEditor, { type MarkdownEditorHandle } from "./Editor.tsx";
import * as engines from "./milkdown.ts";

const locale = vi.hoisted(() => ({ resolvedLanguage: "en" }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: locale, ready: true }),
}));

let root: Root;
let host: HTMLDivElement;
let created: CrepeBuilder[] = [];
const originalFactory = engines.createMarkdownEngine;
const currentEngine = () => created[created.length - 1];
const sourceEditor = () => {
  const element = host.querySelector<HTMLElement>(".markdown-source .cm-editor");
  if (!element) throw new Error("Source editor is not mounted");
  const view = CodeMirror.findFromDOM(element);
  if (!view) throw new Error("CodeMirror view is unavailable");
  return view;
};

function setup() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(engines, "createMarkdownEngine").mockImplementation((...args) => {
    const engine = originalFactory(...args);
    created.push(engine);
    return engine;
  });
  return createRef<MarkdownEditorHandle>();
}

async function waitFor(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    check();
  });
}

async function switchMode(mode: string) {
  await act(async () => {
    host.querySelector<HTMLButtonElement>(`button[value="${mode}"]`)!.click();
    if (mode !== "rich") await import("./SourceEditor.tsx");
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  await vi.waitFor(() => expect(created.every((engine) => engine.editor.status === EditorStatus.Destroyed)).toBe(true));
  host?.remove();
  created = [];
  locale.resolvedLanguage = "en";
  vi.restoreAllMocks();
});

describe("React Markdown adapter", () => {
  it("mounts and disposes readonly README under StrictMode without marking it dirty", async () => {
    const ref = setup();
    const onChange = vi.fn();
    const onDirty = vi.fn();
    await act(async () =>
      root.render(
        <StrictMode>
          <MarkdownEditor ref={ref} value="# README" readOnly displayOnly onChange={onChange} onDirty={onDirty} />
        </StrictMode>,
      ),
    );
    await waitFor(() => expect(host.querySelectorAll(".ProseMirror")).toHaveLength(1));
    expect(ref.current?.getMarkdown()).toBe("# README");
    expect(onChange).not.toHaveBeenCalled();
    expect(onDirty).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector(".milkdown-toolbar, .milkdown-block-handle, .markdown-source")).toBeNull();
    expect(host.querySelector(".markdown-view-switch")).toBeNull();
  });

  it("exposes an edit before the listener debounce and preserves it on a language change", async () => {
    const ref = setup();
    const onChange = vi.fn();
    const onDirty = vi.fn();
    const render = () =>
      root.render(<MarkdownEditor ref={ref} value="Original" onChange={onChange} onDirty={onDirty} />);
    await act(async () => render());
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    act(() => {
      currentEngine().editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.insertText("New ", 1));
      });
    });
    expect(onDirty).toHaveBeenCalledOnce();
    expect(ref.current?.getMarkdown()).toContain("New Original");
    locale.resolvedLanguage = "zh";
    await act(async () => render());
    await waitFor(() => expect(host.querySelector(".ProseMirror")?.textContent).toContain("New Original"));
    expect(ref.current?.getMarkdown()).toContain("New Original");
  });

  it("keeps the current draft when switching to source and back, with no diff mode", async () => {
    const ref = setup();
    function Document() {
      const [value, setValue] = useState("Original");
      return <MarkdownEditor ref={ref} value={value} onChange={setValue} />;
    }
    await act(async () => root.render(<Document />));
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    act(() =>
      currentEngine().editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.insertText("Draft ", 1));
      }),
    );
    await switchMode("source");
    await waitFor(() => expect(sourceEditor().state.doc.toString()).toContain("Draft Original"));
    expect(host.querySelector(".ProseMirror")).toBeNull();
    expect(host.querySelector('button[value="diff"]')).toBeNull();
    await switchMode("rich");
    await waitFor(() => expect(host.querySelector(".ProseMirror")?.textContent).toContain("Draft Original"));
    expect(ref.current?.getMarkdown()).toContain("Draft Original");
  });

  it("synchronizes both panes without feedback or stale saves", async () => {
    const ref = setup();
    function Document() {
      const [value, setValue] = useState("Original");
      return <MarkdownEditor ref={ref} value={value} onChange={setValue} />;
    }
    await act(async () => root.render(<Document />));
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    await switchMode("split");
    await waitFor(() => expect(sourceEditor()).toBeDefined());
    const markdown = "# Source draft\n\nNo normalization yet";
    act(() => {
      const view = sourceEditor();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: markdown } });
    });
    expect(ref.current?.getMarkdown()).toBe(markdown);
    await waitFor(() => expect(host.querySelector(".ProseMirror h1")?.textContent).toBe("Source draft"));
    expect(sourceEditor().state.doc.toString()).toBe(markdown);
    act(() =>
      currentEngine().editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.focus();
        view.dispatch(view.state.tr.insertText("Rich ", 1));
      }),
    );
    expect(ref.current?.getMarkdown()).toContain("Rich Source draft");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    await waitFor(() => expect(sourceEditor().state.doc.toString()).toContain("Rich Source draft"));

    const synchronized = sourceEditor().state.doc.toString();
    act(() =>
      currentEngine().editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.insertText("Unreported ", 1));
      }),
    );
    act(() => {
      const view = sourceEditor();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: synchronized } });
    });
    await waitFor(() => expect(host.querySelector(".ProseMirror h1")?.textContent).toBe("Rich Source draft"));
    expect(ref.current?.getMarkdown()).toBe(synchronized);
  });

  it("accepts replacement content without emitting an edit and updates readonly state", async () => {
    const ref = setup();
    const onChange = vi.fn();
    const onDirty = vi.fn();
    await act(async () =>
      root.render(<MarkdownEditor ref={ref} value="Original" onChange={onChange} onDirty={onDirty} />),
    );
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    await act(async () =>
      root.render(<MarkdownEditor ref={ref} value="Replacement" readOnly onChange={onChange} onDirty={onDirty} />),
    );
    expect(ref.current?.getMarkdown()).toBe("Replacement");
    expect(host.querySelector(".ProseMirror")?.textContent).toContain("Replacement");
    expect(currentEngine().editor.action((ctx) => ctx.get(editorViewCtx).editable)).toBe(false);
    expect(onDirty).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the rich selection when the source changes another block", async () => {
    setup();
    const render = (value: string) => root.render(<MarkdownEditor value={value} onChange={vi.fn()} />);
    await act(async () => render("First\n\nSecond"));
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    const selection = () =>
      currentEngine().editor.action((ctx) => {
        const { $from } = ctx.get(editorViewCtx).state.selection;
        return [$from.parent.textContent, $from.parentOffset];
      });
    act(() =>
      currentEngine().editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10)));
      }),
    );
    expect(selection()).toEqual(["Second", 2]);
    await act(async () => render("First line\n\nSecond"));
    await waitFor(() => expect(host.querySelector(".ProseMirror")?.textContent).toContain("First line"));
    expect(selection()).toEqual(["Second", 2]);
  });

  it("keeps only view switches in the footer, without a separate image insertion entry", async () => {
    setup();
    await act(async () => root.render(<MarkdownEditor value="Document" onChange={vi.fn()} />));
    await waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    const footer = host.querySelector(".markdown-view-switch");
    expect(footer).not.toBeNull();
    expect([...footer!.querySelectorAll("button")].map((button) => button.value)).toEqual(["rich", "source", "split"]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => root.render(<MarkdownEditor value="Document" readOnly onChange={vi.fn()} />));
    expect(host.querySelector(".markdown-view-switch button[aria-label='toolbar.image']")).toBeNull();
  });
});
