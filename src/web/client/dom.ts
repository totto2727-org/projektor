export const appendToDocumentBody = (child: Node): void => {
  // oxlint-disable-next-line unicorn/prefer-dom-node-append -- The Cloudflare HTMLRewriter Element type restricts append to response data.
  document.body.appendChild(child)
}
