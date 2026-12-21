import type { CrepeBuilder } from "@milkdown/crepe/builder";
import { oneDark } from "@codemirror/theme-one-dark";
import { setCodeMirrorTheme } from "@milkdown/crepe/feature/code-mirror";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { EditorStatus } from "@milkdown/kit/core";
import { Alert, Box, LinearProgress, ToggleButton, ToggleButtonGroup, Tooltip, alpha, useTheme } from "@mui/material";
import React, { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createMarkdownEngine } from "./milkdown.ts";
import "./editor.css";
import CodeOutlined from "../../Icons/CodeOutlined.tsx";
import PanelLeft from "../../Icons/PanelLeft.tsx";
import TextEditStyle from "../../Icons/TextEditStyle.tsx";

const SourceEditor = lazy(() => import("./SourceEditor.tsx"));
type MarkdownMode = "rich" | "source" | "split";

export interface MarkdownEditorProps {
  value: string;
  darkMode?: boolean;
  onChange: (value: string) => void;
  onDirty?: () => void;
  readOnly?: boolean;
  displayOnly?: boolean;
  onSaveShortcut?: () => void;
  imageAutocompleteSuggestions?: string[] | null;
  imagePreviewHandler?: (imageSource: string) => Promise<string>;
  imageUploadHandler?: ((image: File) => Promise<string>) | null;
}

export interface MarkdownEditorHandle {
  getMarkdown: () => string;
}

const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>((props, ref) => {
  const { t, i18n, ready: translationsReady } = useTranslation("markdown_editor", { useSuspense: false });
  const theme = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<CrepeBuilder | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [mode, setMode] = useState<MarkdownMode>("rich");
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [sourceValue, setSourceValue] = useState(props.value);
  const draft = useRef(props.value);
  const richInput = useRef<string | null>(props.value);
  const richDirty = useRef(false);
  const applying = useRef(false);
  const lastEdit = useRef<"rich" | "source">("source");
  const pending = useRef<ReturnType<typeof setTimeout>>();
  const showRich = mode !== "source" || !!props.displayOnly;
  const showSource = mode !== "rich" && !props.displayOnly;

  const cancelPending = () => {
    clearTimeout(pending.current);
    pending.current = undefined;
  };
  const currentMarkdown = () =>
    lastEdit.current === "rich" && richDirty.current && engine.current?.editor.status === EditorStatus.Created
      ? engine.current.getMarkdown()
      : draft.current;
  useImperativeHandle(ref, () => ({ getMarkdown: currentMarkdown }));

  const publish = (markdown: string) => {
    draft.current = markdown;
    setSourceValue(markdown);
    if (markdown !== latest.current.value) latest.current.onChange(markdown);
  };
  const updateRich = (markdown: string) => {
    const crepe = engine.current;
    if (!crepe || crepe.editor.status !== EditorStatus.Created || richInput.current === markdown) return;
    applying.current = true;
    try {
      // Only the blocks that differ change, so the selection in the other blocks stays where it was.
      // The change is applied at once, also during a composition, so that `applying` covers it.
      crepe.setMarkdown(markdown, { deferWhileComposing: false });
      richInput.current = markdown;
      richDirty.current = false;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      applying.current = false;
    }
  };
  const flushSource = () => {
    if (lastEdit.current !== "source") return;
    cancelPending();
    updateRich(draft.current);
  };
  const sourceChanged = (markdown: string) => {
    lastEdit.current = "source";
    richDirty.current = false;
    publish(markdown);
    cancelPending();
    pending.current = setTimeout(() => {
      pending.current = undefined;
      if (lastEdit.current === "source") updateRich(draft.current);
    }, 200);
  };

  useEffect(() => {
    if (!translationsReady || !showRich || !host.current) return;
    const mount = document.createElement("div");
    host.current.append(mount);
    let disposed = false;
    let initialized = false;
    richDirty.current = false;
    setReady(false);
    setError("");
    const reportError = (failure: Error) => {
      if (!disposed) setError(failure.message);
    };
    const initial = draft.current;
    const crepe = createMarkdownEngine(mount, {
      value: initial,
      readOnly: !!latest.current.readOnly,
      displayOnly: !!latest.current.displayOnly,
      translate: (key, values) => t(key, values),
      isReadOnly: () => !!latest.current.readOnly,
      preview: (value) => latest.current.imagePreviewHandler?.(value) ?? Promise.resolve(value),
      upload: async (file) => {
        if (!latest.current.imageUploadHandler || latest.current.readOnly) {
          throw new Error(t("editor.uploadUnavailable", { defaultValue: "Image upload is unavailable" }));
        }
        return latest.current.imageUploadHandler(file);
      },
      imageSuggestions: () => latest.current.imageAutocompleteSuggestions ?? [],
      onChange: (markdown) => {
        if (
          disposed ||
          !initialized ||
          applying.current ||
          latest.current.readOnly ||
          lastEdit.current !== "rich" ||
          !richDirty.current ||
          markdown === draft.current
        )
          return;
        richInput.current = markdown;
        publish(markdown);
      },
      onDirty: () => {
        if (disposed || !initialized || applying.current || latest.current.readOnly) return;
        cancelPending();
        lastEdit.current = "rich";
        richDirty.current = true;
        richInput.current = null;
        latest.current.onDirty?.();
      },
      onError: reportError,
    });
    const created = crepe.create();
    created
      .then(() => {
        if (disposed) return;
        engine.current = crepe;
        richInput.current = initial;
        updateRich(draft.current);
        initialized = true;
        setReady(true);
      })
      .catch((failure: unknown) => reportError(failure instanceof Error ? failure : new Error(String(failure))));
    return () => {
      if (lastEdit.current === "rich" && richDirty.current && crepe.editor.status === EditorStatus.Created) {
        draft.current = crepe.getMarkdown();
      }
      disposed = true;
      cancelPending();
      engine.current = null;
      mount.remove();
      void created
        .then(
          () => crepe.destroy(),
          () => crepe.destroy(),
        )
        .catch((failure: unknown) => console.error("Failed to dispose Markdown editor", failure));
    };
  }, [showRich, props.displayOnly, translationsReady, i18n.resolvedLanguage]);

  useEffect(() => {
    if (props.value === draft.current) return;
    cancelPending();
    draft.current = props.value;
    setSourceValue(props.value);
    lastEdit.current = "source";
    richDirty.current = false;
    updateRich(props.value);
  }, [props.value]);

  useEffect(() => {
    engine.current?.setReadonly(!!props.readOnly);
  }, [props.readOnly, ready]);

  useEffect(() => {
    if (engine.current && ready) {
      engine.current.editor.action(setCodeMirrorTheme(props.darkMode ? oneDark : []));
    }
  }, [props.darkMode, props.displayOnly, ready]);

  useEffect(() => () => cancelPending(), []);

  const changeMode = (next: MarkdownMode) => {
    const markdown = currentMarkdown();
    if (!props.readOnly) publish(markdown);
    else setSourceValue(markdown);
    flushSource();
    setError("");
    setMode(next);
  };

  return (
    <Box
      className="cloudreve-markdown"
      data-readonly={!!props.readOnly}
      data-display-only={!!props.displayOnly}
      data-theme={props.darkMode ? "dark" : "light"}
      data-mode={mode}
      sx={{
        display: "flex",
        flexDirection: "column",
        "& .milkdown": {
          "--crepe-color-background": theme.palette.background.paper,
          "--crepe-color-on-background": theme.palette.text.primary,
          "--crepe-color-surface": theme.palette.background.default,
          "--crepe-color-surface-low": theme.palette.action.hover,
          "--crepe-color-on-surface": theme.palette.text.primary,
          "--crepe-color-on-surface-variant": theme.palette.text.secondary,
          "--crepe-color-outline": theme.palette.divider,
          "--crepe-color-primary": theme.palette.primary.main,
          "--crepe-color-secondary": theme.palette.action.selected,
          "--crepe-color-on-secondary": theme.palette.text.primary,
          "--crepe-color-hover": theme.palette.action.hover,
          "--crepe-color-selected": theme.palette.action.selected,
          "--crepe-color-inline-area": theme.palette.action.hover,
          "--markdown-block-background": alpha(theme.palette.primary.main, theme.palette.mode === "dark" ? 0.12 : 0.04),
          "--crepe-font-default": theme.typography.fontFamily ?? "inherit",
          "--crepe-font-title": theme.typography.fontFamily ?? "inherit",
        },
      }}
      onKeyDown={(event) => {
        if (!event.defaultPrevented && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          props.onSaveShortcut?.();
        }
      }}
    >
      {error && (
        <Alert severity="error" onClose={() => setError("")}>
          {t("editor.error", { defaultValue: "The editor could not complete this operation." })} {error}
        </Alert>
      )}
      {showRich && (!translationsReady || !ready) && !error && <LinearProgress />}
      <Box className="markdown-panes">
        {showRich && <Box ref={host} className="markdown-rich" onFocusCapture={flushSource} />}
        {showSource && (
          <Suspense fallback={<LinearProgress />}>
            <SourceEditor
              value={sourceValue}
              readOnly={!!props.readOnly}
              darkMode={!!props.darkMode}
              onChange={sourceChanged}
              onSave={() => props.onSaveShortcut?.()}
            />
          </Suspense>
        )}
      </Box>
      {!props.displayOnly && (
        <Box
          className="markdown-view-switch"
          sx={{ display: "flex", justifyContent: "flex-end", alignItems: "center", flexShrink: 0, p: 1 }}
        >
          <ToggleButtonGroup
            size="small"
            exclusive
            value={mode}
            onChange={(_, value: MarkdownMode | null) => {
              if (value) changeMode(value);
            }}
          >
            <Tooltip title={t("toolbar.richText")}>
              <ToggleButton value="rich" aria-label={t("toolbar.richText")}>
                <TextEditStyle sx={{ fontSize: 24 }} />
              </ToggleButton>
            </Tooltip>
            <Tooltip title={t("toolbar.source")}>
              <ToggleButton value="source" aria-label={t("toolbar.source")}>
                <CodeOutlined sx={{ fontSize: 24 }} />
              </ToggleButton>
            </Tooltip>
            <Tooltip title={t("editor.sideBySide", { defaultValue: "Side by side" })}>
              <ToggleButton value="split" aria-label={t("editor.sideBySide", { defaultValue: "Side by side" })}>
                <PanelLeft sx={{ fontSize: 24 }} />
              </ToggleButton>
            </Tooltip>
          </ToggleButtonGroup>
        </Box>
      )}
    </Box>
  );
});

MarkdownEditor.displayName = "MarkdownEditor";
export default MarkdownEditor;
