'use strict';
// Loaded by the container before the server (`node --require`). It removes request headers
// that Next would obey from anybody who knows a value that is in the public image.
//
// Next filters its other internal headers (the x-middleware-* family among them) from
// incoming requests itself, and does not read x-middleware-subrequest at all.
const { Server } = require('node:http');

// On-demand revalidation would break with these gone; the app has no page that is revalidated.
const STRIPPED_HEADERS = Object.freeze([
  // With the build's previewModeId (.next/server/preview-props.json) it skips the proxy.
  'x-prerender-revalidate',
  // Its companion: only read together with the one above.
  'x-prerender-revalidate-if-generated',
]);

/**
 * @param {Pick<import('node:http').IncomingMessage, 'headers' | 'headersDistinct' | 'rawHeaders'>} message
 */
function stripInternalHeaders(message) {
  // Node builds both objects from rawHeaders when first asked, counting its entries as they
  // arrived: they have to be built before rawHeaders gets shorter.
  const { headers, headersDistinct, rawHeaders } = message;
  for (const name of STRIPPED_HEADERS) {
    delete headers[name];
    delete headersDistinct[name];
  }
  // Names and values alternate.
  for (let i = rawHeaders.length - 2; i >= 0; i -= 2) {
    if (STRIPPED_HEADERS.includes(rawHeaders[i].toLowerCase())) rawHeaders.splice(i, 2);
  }
}

// Every way a request reaches a server's listeners.
const REQUEST_EVENTS = ['request', 'upgrade', 'connect', 'checkContinue', 'checkExpectation'];

// On the prototype, so that it holds for any server, however and whenever it is made.
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (REQUEST_EVENTS.includes(String(event))) stripInternalHeaders(args[0]);
  return emit.call(this, event, ...args);
};

module.exports = { STRIPPED_HEADERS, stripInternalHeaders };
