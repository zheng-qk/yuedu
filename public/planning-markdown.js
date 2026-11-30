import markdownit from './markdown-it.min.js';

const markdown = markdownit({html:false, breaks:true, linkify:false}).disable('image');
markdown.validateLink = url => /^https?:\/\//i.test(url);
const openLink = markdown.renderer.rules.link_open || ((tokens, index, options, env, renderer) => renderer.renderToken(tokens, index, options));
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return openLink(tokens, index, options, env, renderer);
};

export function planningMarkdown(text) {
  return markdown.render(String(text ?? ''));
}

const sources = new WeakMap();

// Keep already-rendered blocks and defer updates while a reader is selecting this reply.
export function updatePlanningMarkdown(element, text) {
  if (sources.get(element) === text) return;
  const selection = element.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(element, true)) return;

  const template = element.ownerDocument.createElement('template');
  template.innerHTML = planningMarkdown(text);
  const incoming = [...template.content.childNodes];
  let current = element.firstChild;
  for (const node of incoming) {
    if (!current) {
      element.append(node);
      continue;
    }
    const next = current.nextSibling;
    if (!current.isEqualNode(node)) current.replaceWith(node);
    current = next;
  }
  while (current) {
    const next = current.nextSibling;
    current.remove();
    current = next;
  }
  sources.set(element, text);
}
