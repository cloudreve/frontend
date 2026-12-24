import { languages } from "@codemirror/language-data";
import { oneDark } from "@codemirror/theme-one-dark";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { blockEdit } from "@milkdown/crepe/feature/block-edit";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { table } from "@milkdown/crepe/feature/table";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { clearTextInCurrentBlockCommand, imageSchema, wrapInBlockTypeCommand } from "@milkdown/kit/preset/commonmark";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import { $prose, $view } from "@milkdown/kit/utils";
import { markdownExtensions } from "./extensions.ts";
import { createImageResolver, isMarkdownImageSource } from "./images.ts";
import { nativeDrop } from "./nativeDrop.ts";
import { createImageView, imageMenuIcon, insertImagePlaceholder } from "./imageView.ts";

interface MarkdownEngineOptions {
  value: string;
  readOnly: boolean;
  displayOnly: boolean;
  translate: (key: string, values?: Record<string, unknown>) => string;
  isReadOnly: () => boolean;
  onChange: (value: string) => void;
  onDirty: () => void;
  imageSuggestions?: () => string[];
  onError: (error: Error) => void;
  preview: (source: string) => Promise<string>;
  upload: (file: File) => Promise<string>;
}

export function createMarkdownEngine(root: HTMLElement, options: MarkdownEngineOptions): CrepeBuilder {
  const t = options.translate;
  const images = createImageResolver(options.preview, options.onError);
  const upload = async (file: File): Promise<string> => {
    try {
      if (options.isReadOnly()) throw new Error("Markdown is read-only");
      const source = await options.upload(file);
      if (!isMarkdownImageSource(source)) throw new Error("Unsupported uploaded image URL");
      return source;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      options.onError(failure);
      throw failure;
    }
  };
  // CrepeBuilder bundles only the features that are added. Crepe bundles all of them, also AI, LaTeX and MDX.
  const crepe = new CrepeBuilder({
    root,
    defaultValue: options.value,
    // Blocks that the user did not edit are written back as they were in the file.
    preserveSource: true,
  });
  // In the order that Crepe adds them.
  const editing = !options.displayOnly;
  if (editing) crepe.addFeature(cursor);
  crepe.addFeature(listItem);
  if (editing) crepe.addFeature(linkTooltip, { inputPlaceholder: t("createLink.urlPlaceholder") });
  if (editing) {
    crepe.addFeature(blockEdit, {
      blockHandle: { getOffset: () => 8 },
      textGroup: {
        label: t("editor.blocks"),
        text: { label: t("toolbar.blockTypes.paragraph") },
        h1: { label: t("toolbar.blockTypes.heading", { level: 1 }) },
        h2: { label: t("toolbar.blockTypes.heading", { level: 2 }) },
        h3: { label: t("toolbar.blockTypes.heading", { level: 3 }) },
        h4: { label: t("toolbar.blockTypes.heading", { level: 4 }) },
        h5: { label: t("toolbar.blockTypes.heading", { level: 5 }) },
        h6: { label: t("toolbar.blockTypes.heading", { level: 6 }) },
        quote: { label: t("toolbar.blockTypes.quote") },
        divider: { label: t("toolbar.thematicBreak") },
      },
      listGroup: {
        label: t("editor.lists"),
        bulletList: { label: t("toolbar.bulletedList") },
        orderedList: { label: t("toolbar.numberedList") },
        taskList: { label: t("toolbar.checkList") },
      },
      advancedGroup: {
        label: t("editor.insert"),
        image: null,
        math: null,
        codeBlock: { label: t("toolbar.codeBlock") },
        table: { label: t("toolbar.table") },
      },
      buildMenu: (builder) => {
        const icon =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12h8M12 8v8"/></svg>';
        builder.getGroup("advanced").group.items.unshift({
          key: "cloudreve-image",
          label: t("toolbar.image"),
          icon: imageMenuIcon,
          onRun: (ctx: Ctx) => {
            ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
            insertImagePlaceholder(ctx);
          },
        });
        builder.getGroup("advanced").addItem("frontmatter", {
          label: t("toolbar.editFrontmatter"),
          icon,
          onRun: (ctx: Ctx) => {
            ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
            const view = ctx.get(editorViewCtx);
            const { doc, schema } = view.state;
            const tr = view.state.tr;
            if (doc.firstChild?.type.name !== "frontmatter") {
              tr.insert(0, schema.nodes.frontmatter.create(null, schema.text('title: ""')));
            }
            view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView());
          },
        });
        const admonitions = builder.addGroup("admonition", t("toolbar.admonition"));
        for (const name of ["note", "tip", "info", "caution", "danger"]) {
          admonitions.addItem(name, {
            label: t(`admonitions.${name}`),
            icon,
            onRun: (ctx: Ctx) => {
              const commands = ctx.get(commandsCtx);
              commands.call(clearTextInCurrentBlockCommand.key);
              commands.call(wrapInBlockTypeCommand.key, {
                nodeType: ctx.get(editorViewCtx).state.schema.nodes.containerDirective,
                attrs: { name, attributes: {} },
              });
            },
          });
        }
      },
    });
  }
  crepe.addFeature(placeholder);
  if (editing) {
    crepe.addFeature(toolbar, {
      boldLabel: t("toolbar.bold"),
      italicLabel: t("toolbar.italic"),
      codeLabel: t("toolbar.inlineCode"),
      linkLabel: t("toolbar.link"),
      strikethroughLabel: t("toolbar.strikethrough"),
    });
  }
  crepe.addFeature(codeMirror, {
    // The defaults that Crepe sets for this feature.
    theme: oneDark,
    languages: [...languages],
    renderPreview: () => null,
    previewOnlyByDefault: false,
    searchPlaceholder: t("codeBlock.selectLanguage"),
    copyText: t("linkPreview.copyToClipboard"),
  });
  if (editing) crepe.addFeature(table);
  crepe.setReadonly(options.readOnly);
  // Standard image nodes preserve descriptive alt/title text instead of storing a resize ratio in alt.
  crepe.editor
    .use(
      $view(imageSchema.node, () =>
        createImageView({
          resolve: images.resolve,
          upload,
          suggestions: options.imageSuggestions ?? (() => []),
          translate: t,
          onError: options.onError,
        }),
      ),
    )
    .use(markdownExtensions)
    .use(nativeDrop)
    .config((ctx) => {
      ctx.update(uploadConfig.key, (previous) => ({
        ...previous,
        uploader: async (files, schema) => {
          if (options.isReadOnly()) return [];
          const nodes = await Promise.all(
            Array.from(files)
              .filter((file) => file.type.startsWith("image/"))
              .map(async (file) => schema.nodes.image.create({ src: await upload(file), alt: file.name, title: "" })),
          );
          return options.isReadOnly() ? [] : nodes;
        },
      }));
    })
    .use(
      $prose(
        () =>
          new Plugin({
            view: () => ({
              update: (view, previous) => {
                if (!previous.doc.eq(view.state.doc)) options.onDirty();
              },
            }),
          }),
      ),
    );
  crepe.on((listener) => {
    listener.markdownUpdated((_ctx, markdown) => options.onChange(markdown));
  });
  root.addEventListener("error", images.retry, true);
  crepe.on((listener) => listener.destroy(() => root.removeEventListener("error", images.retry, true)));
  return crepe;
}
