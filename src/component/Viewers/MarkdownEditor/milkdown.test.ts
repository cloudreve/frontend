import type { CrepeBuilder } from "@milkdown/crepe/builder";
import { editorViewCtx, schemaCtx } from "@milkdown/kit/core";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import { NodeSelection, TextSelection } from "@milkdown/kit/prose/state";
import { replaceAll } from "@milkdown/kit/utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMarkdownEngine } from "./milkdown.ts";
import { insertImagePlaceholder } from "./imageView.ts";

const editors: CrepeBuilder[] = [];

async function create(
  markdown: string,
  readOnly = true,
  displayOnly = true,
  resolve?: (src: string) => Promise<string>,
  uploadImage?: (file: File) => Promise<string>,
) {
  const root = document.createElement("div");
  document.body.append(root);
  const onChange = vi.fn();
  const onDirty = vi.fn();
  const onError = vi.fn();
  const preview = vi.fn(
    resolve ?? (async (src: string) => `https://storage.example/${encodeURIComponent(src)}?sign=test`),
  );
  const upload = vi.fn(uploadImage ?? (async () => "./images/uploaded.png"));
  const editor = createMarkdownEngine(root, {
    value: markdown,
    readOnly,
    displayOnly,
    translate: (key) => key,
    isReadOnly: () => readOnly,
    onChange,
    onDirty,
    onError,
    preview,
    upload,
  });
  editors.push(editor);
  await editor.create();
  return { editor, root, preview, upload, onChange, onDirty, onError };
}

function chooseImage(root: HTMLElement) {
  const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["image"], "photo.png", { type: "image/png" });
  Object.defineProperty(input, "files", { value: Object.assign([file], { item: () => file }) });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return file;
}

afterEach(async () => {
  for (const editor of editors.splice(0)) await editor.destroy();
  document.body.replaceChildren();
});

describe("Milkdown Markdown integration", () => {
  it("offers image insertion in the Insert category and inserts a focused placeholder", async () => {
    const { root, editor } = await create("", false, false);
    // The slash menu is built the first time it opens.
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.focus();
      view.dispatch(view.state.tr.insertText("/", 1));
    });
    await vi.waitFor(() => expect(root.querySelector(".milkdown-slash-menu .menu-group li")).not.toBeNull());
    const group = [...root.querySelectorAll(".milkdown-slash-menu .menu-group")].find(
      (element) => element.querySelector("h6")?.textContent === "editor.insert",
    );
    const item = group?.querySelector("li");
    expect(item?.textContent?.trim()).toBe("toolbar.image");
    item?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    item?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.activeElement).toBe(root.querySelector(".markdown-image-url")));
    expect(editor.getMarkdown()).toContain("![]()");
  });

  it("fills an image placeholder with a relative link without persisting its preview URL", async () => {
    const { root, editor } = await create("![]()", false, false);
    const input = root.querySelector<HTMLInputElement>(".markdown-image-url")!;
    input.value = "../images/photo.png";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector<HTMLImageElement>(".image-inline")?.src).toContain("sign=test"));
    expect(editor.getMarkdown()).toContain("![](../images/photo.png)");
    expect(editor.getMarkdown()).not.toContain("sign=test");
    expect(root.querySelector(".markdown-image-placeholder")).toBeNull();
  });

  it("inserts the placeholder as its own block without absorbing the current heading", async () => {
    const { root, editor } = await create("# Heading\n\nBody", false, false);
    editor.editor.action(insertImagePlaceholder);
    expect(root.querySelector("h1 .markdown-image-placeholder")).toBeNull();
    expect(root.querySelector("p .markdown-image-placeholder")).not.toBeNull();
    expect(editor.getMarkdown()).toContain("# Heading");
    expect(editor.getMarkdown()).toContain("![]()");
  });

  it("rejects unsafe placeholder URLs without modifying the image node", async () => {
    const { root, editor, onError } = await create("![]()", false, false);
    const input = root.querySelector<HTMLInputElement>(".markdown-image-url")!;
    input.value = "javascript:alert(1)";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(editor.getMarkdown()).toContain("![]()");
    expect(root.querySelector(".markdown-image-error")?.textContent).toBe("uploadImage.invalidUrl");
    expect(onError).toHaveBeenCalledOnce();
  });

  it("uploads directly from the placeholder and keeps the filename as alt text", async () => {
    const { root, editor, upload } = await create("![]()", false, false);
    const file = chooseImage(root);
    await vi.waitFor(() => expect(editor.getMarkdown()).toContain("![photo.png](./images/uploaded.png)"));
    expect(upload).toHaveBeenCalledExactlyOnceWith(file);
  });

  it("reports upload failures and allows retrying the placeholder", async () => {
    const { root, editor, onError } = await create("![]()", false, false, undefined, async () => {
      throw new Error("Upload failed");
    });
    chooseImage(root);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(root.querySelector(".markdown-image-error")?.textContent).toBe("Upload failed");
    expect(root.querySelector<HTMLButtonElement>(".markdown-image-upload")?.disabled).toBe(false);
    expect(editor.getMarkdown()).toContain("![]()");
  });
  it.each(["removed", "readonly"])("does not apply an upload after the placeholder becomes %s", async (change) => {
    let finish: (source: string) => void = () => {};
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const { root, editor } = await create("![]()", false, false, undefined, () => pending);
    chooseImage(root);
    if (change === "removed") editor.editor.action(replaceAll("Replacement"));
    else editor.setReadonly(true);
    finish("./late.png");
    await pending;
    await Promise.resolve();
    expect(editor.getMarkdown()).not.toContain("late.png");
    expect(editor.getMarkdown()).toContain(change === "removed" ? "Replacement" : "![]()");
  });

  it.each([true, false])("highlights code fences, including readonly README (readonly=%s)", async (readOnly) => {
    const { root } = await create("```javascript\nconst answer = 42;\nconsole.log(answer);\n```", readOnly, readOnly);
    await vi.waitFor(() => {
      const tokens = [...root.querySelectorAll(".milkdown-code-block .cm-line span")];
      expect(tokens.some((token) => token.textContent === "const")).toBe(true);
    });
  });

  it.each([true, false])(
    "handles an internally dragged block cancelled by outer React DnD (readonly=%s)",
    async (readOnly) => {
      const { editor } = await create("First\n\nSecond", readOnly);
      editor.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const selection = NodeSelection.create(view.state.doc, 0);
        view.dispatch(view.state.tr.setSelection(selection));
        view.dragging = { slice: selection.content(), move: true };
        const position = vi
          .spyOn(view, "posAtCoords")
          .mockReturnValue({ pos: view.state.doc.content.size, inside: -1 });
        const files: File[] = [];
        const items: DataTransferItem[] = [];
        const transfer: DataTransfer = {
          dropEffect: "move",
          effectAllowed: "copyMove",
          types: ["text/html"],
          files: Object.assign(files, { item: (index: number) => files[index] ?? null }),
          items: {
            length: 0,
            add: () => null,
            remove: () => {},
            clear: () => {},
            [Symbol.iterator]: () => items.values(),
          },
          getData: () => "",
          setData: () => {},
          clearData: () => {},
          setDragImage: () => {},
        };
        const event = new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true });
        event.preventDefault();
        view.dom.dispatchEvent(event);
        position.mockRestore();
      });
      expect(editor.getMarkdown().trim()).toBe(readOnly ? "First\n\nSecond" : "Second\n\nFirst");
    },
  );

  it.each([true, false])("does not turn document HTML into active DOM (readonly=%s)", async (readOnly) => {
    const { root, editor } = await create(
      [
        "# Document",
        "",
        '<script src="data:text/javascript,void(0)"></script>',
        "",
        '<iframe srcdoc="<script>void(0)</script>"></iframe>',
        "",
        '<div onclick="void(0)">unsafe HTML</div>',
        "",
        '<img src="missing" onerror="void(0)" />',
        "",
        "[unsafe](javascript:void(0))",
        "",
        "```javascript",
        "<script>this is code, not HTML</script>",
        "```",
      ].join("\n"),
      readOnly,
      readOnly,
    );
    expect(root.querySelector("script, iframe, object, embed, [onclick], [onerror], [srcdoc]")).toBeNull();
    for (const anchor of root.querySelectorAll("a")) {
      expect(anchor.getAttribute("href") ?? "").not.toMatch(/^\s*(javascript|data|vbscript):/i);
    }
    expect(root.textContent).toContain("unsafe HTML");
    expect(editor.getMarkdown()).toContain("<script>this is code, not HTML</script>");
    expect(editor.editor.action((ctx) => ctx.get(editorViewCtx).editable)).toBe(!readOnly);
  });

  it("resolves image display URLs but preserves descriptive alt text, title and relative Markdown", async () => {
    const { editor, root, preview } = await create('![A useful description](../images/photo.png "Photo title")');
    await vi.waitFor(() =>
      expect(root.querySelector<HTMLImageElement>("img.image-inline")?.src).toContain("https://storage.example/"),
    );
    expect(preview).toHaveBeenCalledWith("../images/photo.png");
    const markdown = editor.getMarkdown();
    expect(markdown).toContain("../images/photo.png");
    expect(markdown).toContain("A useful description");
    expect(markdown).toContain("Photo title");
    expect(markdown).not.toContain("sign=test");
  });

  it("disables image uploads in readonly documents", async () => {
    const { editor, upload } = await create("Readonly document");
    const file = new File(["image"], "image.png", { type: "image/png" });
    const files = Object.assign([file], { item: () => file });
    const result = await editor.editor.action((ctx) =>
      ctx.get(uploadConfig.key).uploader(files, ctx.get(schemaCtx), ctx, 1),
    );
    expect(result).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  it("uses the upload hook and persists its relative path with descriptive alt text", async () => {
    const { editor, upload } = await create("Document", false);
    const file = new File(["image"], "photo.png", { type: "image/png" });
    const files = Object.assign([file], { item: () => file });
    await editor.editor.action(async (ctx) => {
      const nodes = await ctx.get(uploadConfig.key).uploader(files, ctx.get(schemaCtx), ctx, 1);
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.replaceWith(1, 1, nodes));
    });
    expect(upload).toHaveBeenCalledExactlyOnceWith(file);
    expect(editor.getMarkdown()).toContain("![photo.png](./images/uploaded.png)");
  });

  it("ignores stale image resolutions after the Markdown source changes", async () => {
    let finishFirst: (url: string) => void = () => {};
    const first = new Promise<string>((resolve) => {
      finishFirst = resolve;
    });
    const { editor, root } = await create("![Image](first.png)", true, true, (src) =>
      src === "first.png" ? first : Promise.resolve("https://storage.example/second.png"),
    );
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setNodeAttribute(1, "src", "second.png"));
    });
    await vi.waitFor(() => expect(root.querySelector<HTMLImageElement>(".image-inline")?.src).toContain("second.png"));
    finishFirst("https://storage.example/first.png");
    await first;
    await Promise.resolve();
    expect(root.querySelector<HTMLImageElement>(".image-inline")?.src).toContain("second.png");
  });

  it("uses the native block handle and floating selection toolbar, without a fixed top bar", async () => {
    const { editor, root } = await create("Select this text", false, false);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.focus();
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));
    });
    await vi.waitFor(() => expect(root.querySelector(".milkdown-toolbar")?.getAttribute("data-show")).toBe("true"));
    expect(root.querySelector(".milkdown-block-handle")).not.toBeNull();
    expect(root.querySelector(".milkdown-top-bar")).toBeNull();
    const bold = root.querySelector<HTMLButtonElement>('.milkdown-toolbar button[aria-label="toolbar.bold"]');
    expect(bold).not.toBeNull();
    bold?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    expect(editor.getMarkdown()).toContain("**Select**");
  });

  it("preserves frontmatter, nested content, tables and safe directives on serialization", async () => {
    const { editor, root } = await create(
      '---\ntitle: Example\n---\n\n:::note{onclick="void(0)"}\n\n**Important**\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n:::\n',
    );
    expect(root.querySelector(".milkdown-frontmatter")?.textContent).toContain("title: Example");
    expect(root.querySelector(".milkdown-admonition strong")?.textContent).toBe("Important");
    expect(root.querySelector(".milkdown-admonition table")).not.toBeNull();
    expect(root.querySelector("[onclick]")).toBeNull();
    const markdown = editor.getMarkdown();
    expect(markdown).toContain("title: Example");
    expect(markdown).toContain(":::note");
    expect(markdown).toContain("Important");
  });

  it("signals edits immediately, before the debounced Markdown callback", async () => {
    const { editor, onDirty, onChange } = await create("Original", false);
    onDirty.mockClear();
    onChange.mockClear();
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.insertText("Updated ", 1));
    });
    expect(onDirty).toHaveBeenCalledOnce();
    expect(editor.getMarkdown()).toContain("Updated Original");
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
  });

  it("writes the blocks that were not edited back as they were in the file", async () => {
    const markdown = "Title\n=====\n\n|a|b|\n|-|-|\n|1|2|\n\nEdit here\n";
    const { editor } = await create(markdown, false);
    editor.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const end = view.state.doc.content.size;
      view.dispatch(view.state.tr.insertText(" now", end - 1));
    });
    expect(editor.getMarkdown()).toBe("Title\n=====\n\n|a|b|\n|-|-|\n|1|2|\n\nEdit here now\n");
  });

  it("applies the same safe import behavior to source-mode updates", async () => {
    const { editor, root } = await create("Original", false);
    editor.editor.action(replaceAll('<iframe srcdoc="<script>void(0)</script>"></iframe>\n\nUpdated'));
    expect(root.querySelector("iframe, script, [srcdoc]")).toBeNull();
    expect(root.textContent).toContain("Updated");
  });
});
