import { $nodeSchema, $remark } from "@milkdown/kit/utils";
import remarkDirective from "remark-directive";
import remarkFrontmatter from "remark-frontmatter";

const frontmatter = $remark("cloudreve-frontmatter", () => remarkFrontmatter, ["yaml"]);
const directives = $remark("cloudreve-directives", () => remarkDirective);

const frontmatterSchema = $nodeSchema("frontmatter", () => ({
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseDOM: [{ tag: "pre[data-markdown-frontmatter]", preserveWhitespace: "full" }],
  toDOM: () => ["pre", { "data-markdown-frontmatter": "", class: "milkdown-frontmatter" }, ["code", {}, 0]],
  parseMarkdown: {
    match: (node) => node.type === "yaml",
    runner: (state, node, type) => {
      state.openNode(type);
      if (typeof node.value === "string" && node.value) state.addText(node.value);
      state.closeNode();
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === "frontmatter",
    runner: (state, node) => {
      state.addNode("yaml", undefined, node.textContent);
    },
  },
}));

function attributes(value: unknown): Record<string, string | null> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string | null] => typeof entry[1] === "string" || entry[1] === null,
    ),
  );
}

function directiveSchema(type: "containerDirective" | "leafDirective" | "textDirective") {
  const inline = type === "textDirective";
  return $nodeSchema(type, () => ({
    group: inline ? "inline" : "block",
    inline,
    content: type === "containerDirective" ? "block+" : "inline*",
    defining: true,
    attrs: { name: { default: "note", validate: "string" }, attributes: { default: {} } },
    // Directive attributes are preserved in Markdown, never spread onto DOM elements.
    toDOM: (node) => [
      inline ? "span" : "aside",
      { class: "milkdown-admonition", "data-admonition": node.attrs.name },
      0,
    ],
    parseMarkdown: {
      match: (node) => node.type === type,
      runner: (state, node, nodeType) => {
        state.openNode(nodeType, {
          name: typeof node.name === "string" ? node.name : "note",
          attributes: attributes(node.attributes),
        });
        state.next(node.children);
        state.closeNode();
      },
    },
    toMarkdown: {
      match: (node) => node.type.name === type,
      runner: (state, node) => {
        state.openNode(type, undefined, { name: node.attrs.name, attributes: attributes(node.attrs.attributes) });
        state.next(node.content);
        state.closeNode();
      },
    },
  }));
}

export const markdownExtensions = [
  ...frontmatter,
  ...directives,
  ...frontmatterSchema,
  ...directiveSchema("containerDirective"),
  ...directiveSchema("leafDirective"),
  ...directiveSchema("textDirective"),
];
