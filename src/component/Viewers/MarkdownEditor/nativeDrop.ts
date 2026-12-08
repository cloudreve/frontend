import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

export const nativeDrop = $prose(
  () =>
    new Plugin({
      view: (view) => {
        const drop = (event: DragEvent) => {
          if (!event.defaultPrevented || !view.editable || !event.dataTransfer) return;
          if (!view.dragging && !Array.from(event.dataTransfer.files).some((file) => file.type.startsWith("image/")))
            return;
          // React DnD cancels native drops in window capture, before ProseMirror receives them.
          // Forward an uncancelled copy directly, keeping the original event for React DnD's cleanup.
          view.dispatchEvent(
            new DragEvent("drop", {
              dataTransfer: event.dataTransfer,
              clientX: event.clientX,
              clientY: event.clientY,
              ctrlKey: event.ctrlKey,
              altKey: event.altKey,
              shiftKey: event.shiftKey,
              metaKey: event.metaKey,
              cancelable: true,
            }),
          );
        };
        view.dom.addEventListener("drop", drop, true);
        return { destroy: () => view.dom.removeEventListener("drop", drop, true) };
      },
    }),
);
