const key = (n: Node) =>
  n instanceof Element
    ? `${n.nodeName} ${n.getAttribute("data-k") ?? n.getAttribute("data-testid") ?? ""}`
    : n.nodeName;

/**
 * Makes the children of `from` the same as those of `to`, and leaves alone what already is.
 * Elements survive, and with them the focus, scroll positions and running transitions.
 */
export function morph(from: Element, to: Node): void {
  let at = from.firstChild;
  for (const next of [...to.childNodes]) {
    let old: ChildNode | null = at;
    while (old && key(old) !== key(next)) old = old.nextSibling;
    if (!old) {
      from.insertBefore(next, at);
      continue;
    }
    if (old === at) at = at.nextSibling;
    else from.insertBefore(old, at);
    if (old instanceof Element) update(old, next as Element);
    else if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
  }
  while (at) {
    const gone = at;
    at = at.nextSibling;
    gone.remove();
  }
}

function update(from: Element, to: Element): void {
  if (from.hasAttribute("data-keep")) return;
  const same = from.getAttribute("data-h");
  for (const { name } of [...from.attributes])
    if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of to.attributes) {
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
  if (same === null || same !== to.getAttribute("data-h")) morph(from, to);
  // What the singer typed or chose is not in the attributes.
  if (from instanceof HTMLInputElement) {
    const { value } = to as unknown as HTMLInputElement;
    if (from.type === "checkbox") from.checked = to.hasAttribute("checked");
    else if (from.value !== value) from.value = value;
  } else if (from instanceof HTMLSelectElement) {
    from.value = to.querySelector("[selected]")?.getAttribute("value") ?? "";
  }
}
