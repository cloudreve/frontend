import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { imageSchema, paragraphSchema } from "@milkdown/kit/preset/commonmark";
import { NodeSelection } from "@milkdown/kit/prose/state";
import type { NodeViewConstructor } from "@milkdown/kit/prose/view";
import { isMarkdownImageSource } from "./images.ts";

const imagePath = "M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.01";
export const imageMenuIcon = `<svg viewBox="0 0 24 24" style="fill:none" stroke="currentColor" stroke-width="1.5"><path d="${imagePath}"/></svg>`;
let inputId = 0;

export function insertImagePlaceholder(ctx: Ctx) {
  const view = ctx.get(editorViewCtx);
  if (!view.editable) return;
  const image = imageSchema.type(ctx).create();
  const tr = view.state.tr.replaceSelectionWith(paragraphSchema.type(ctx).create(null, image));
  const { $from } = tr.selection;
  if ($from.nodeBefore?.type === image.type) {
    tr.setSelection(NodeSelection.create(tr.doc, $from.pos - image.nodeSize));
  }
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

interface ImageViewOptions {
  resolve: (source: string) => Promise<string>;
  upload: (file: File) => Promise<string>;
  suggestions: () => string[];
  translate: (key: string) => string;
  onError: (error: Error) => void;
}

function icon(path: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(svg.namespaceURI, "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

export function createImageView(options: ImageViewOptions): NodeViewConstructor {
  return (initialNode, view, getPos) => {
    if (initialNode.attrs.src) {
      const dom = document.createElement("span");
      dom.className = "milkdown-image-inline";
      const image = document.createElement("img");
      image.className = "image-inline";
      dom.append(image);
      let generation = 0;
      let source: string | undefined;
      const render = (node: typeof initialNode) => {
        image.alt = node.attrs.alt;
        image.title = node.attrs.title;
        if (source === node.attrs.src) return;
        source = node.attrs.src;
        const current = ++generation;
        image.removeAttribute("src");
        void options.resolve(node.attrs.src).then((url) => {
          if (generation === current) image.src = url;
        });
      };
      render(initialNode);
      return {
        dom,
        update: (node) => {
          if (node.type !== initialNode.type || !node.attrs.src) return false;
          render(node);
          return true;
        },
        destroy: () => {
          generation++;
        },
      };
    }
    let node = initialNode;
    let generation = 0;
    let destroyed = false;
    let uploading = false;
    const t = options.translate;
    const dom = document.createElement("span");
    dom.className = "milkdown-image-inline";
    dom.dataset.empty = "true";
    dom.contentEditable = "false";

    const placeholder = document.createElement("span");
    placeholder.className = "markdown-image-placeholder";
    const uploadButton = document.createElement("button");
    uploadButton.type = "button";
    uploadButton.className = "markdown-image-upload";
    uploadButton.textContent = t("uploadImage.uploadFile");
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.hidden = true;
    const input = document.createElement("input");
    input.type = "text";
    input.inputMode = "url";
    input.enterKeyHint = "go";
    input.autocapitalize = "off";
    input.spellcheck = false;
    input.className = "markdown-image-url";
    input.placeholder = t("uploadImage.pasteLink");
    input.setAttribute("aria-label", t("uploadImage.autoCompletePlaceholder"));
    const suggestions = document.createElement("datalist");
    suggestions.id = `markdown-image-suggestions-${++inputId}`;
    input.setAttribute("list", suggestions.id);
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "markdown-image-confirm";
    confirm.setAttribute("aria-label", t("toolbar.image"));
    confirm.title = t("toolbar.image");
    confirm.append(icon("M4 12l5 5L20 6"));
    const error = document.createElement("span");
    error.className = "markdown-image-error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const empty = document.createElement("span");
    empty.className = "markdown-image-empty";
    empty.textContent = t("uploadImage.emptyImage");
    placeholder.append(icon(imagePath), uploadButton, fileInput, input, suggestions, confirm, error);
    dom.append(placeholder, empty);

    const updateControls = () => {
      uploadButton.hidden = !!input.value && !uploading;
      uploadButton.textContent = t(uploading ? "uploadImage.uploading" : "uploadImage.uploadFile");
      uploadButton.disabled = fileInput.disabled = input.disabled = confirm.disabled = uploading;
      confirm.hidden = !input.value || uploading;
      placeholder.setAttribute("aria-busy", String(uploading));
    };
    const commit = (value: string, alt?: string) => {
      if (destroyed || !view.editable) return;
      const src = value.trim();
      if (!isMarkdownImageSource(src)) {
        const failure = new Error(t("uploadImage.invalidUrl"));
        error.textContent = failure.message;
        error.hidden = false;
        options.onError(failure);
        return;
      }
      const pos = getPos();
      if (pos === undefined) return;
      const current = view.state.doc.nodeAt(pos);
      if (current?.type !== node.type || current.attrs.src !== node.attrs.src) return;
      const restoreFocus = dom.contains(document.activeElement);
      view.dispatch(
        view.state.tr.setNodeMarkup(pos, undefined, {
          ...current.attrs,
          src,
          alt: current.attrs.alt || alt || "",
        }),
      );
      if (restoreFocus) view.focus();
    };
    input.oninput = () => {
      error.hidden = true;
      updateControls();
    };
    input.onfocus = () => {
      suggestions.replaceChildren(
        ...options.suggestions().map((value) => {
          const option = document.createElement("option");
          option.value = value;
          return option;
        }),
      );
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      commit(input.value);
    };
    confirm.onclick = () => commit(input.value);
    uploadButton.onclick = () => {
      if (view.editable && !uploading) fileInput.click();
    };
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file || !view.editable || uploading) return;
      const current = ++generation;
      uploading = true;
      error.hidden = true;
      updateControls();
      try {
        const src = await options.upload(file);
        if (!destroyed && current === generation) commit(src, file.name);
      } catch (failure) {
        if (!destroyed && current === generation) {
          error.textContent = failure instanceof Error ? failure.message : String(failure);
          error.hidden = false;
        }
      } finally {
        if (!destroyed && current === generation) {
          uploading = false;
          updateControls();
        }
      }
    };

    updateControls();
    return {
      dom,
      update: (updated) => {
        if (updated.type !== initialNode.type || updated.attrs.src) return false;
        node = updated;
        return true;
      },
      selectNode: () => {
        dom.classList.add("selected");
        queueMicrotask(() => {
          if (!destroyed && view.editable) input.focus();
        });
      },
      deselectNode: () => dom.classList.remove("selected"),
      stopEvent: (event) => event.target instanceof globalThis.Node && placeholder.contains(event.target),
      ignoreMutation: (mutation) => mutation.type !== "selection",
      destroy: () => {
        destroyed = true;
        generation++;
      },
    };
  };
}
